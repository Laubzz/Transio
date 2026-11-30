import {
  Encoder,
  Profile,
  type FileIdMesg,
  type WorkoutMesg,
  type WorkoutStepMesg,
} from "@garmin/fitsdk";
import {
  buildWorkout,
  paces,
  type Intensity,
  type Profile as RunProfile,
  type Session,
  type Week,
} from "@/engine";

/**
 * Entraînement structuré au format FIT (Garmin et la plupart des montres) pour une séance de
 * course : échauffement, répétitions avec récupération, retour au calme, avec une plage
 * d'allure par bloc quand le temps de référence sur 5 km est connu.
 */

const TEST_DISTANCE_M: Record<string, number | null> = {
  "5k": 5000,
  "10k": 10000,
  semi: 21097,
  trail: null,
};

/** Plage de vitesse en mm/s (unité brute FIT) pour une intensité, ou `null` (au ressenti). */
function speedRange(
  profile: RunProfile,
  intensity: Intensity,
  paceSec?: number,
): [number, number] | null {
  // Allure du temps visé sur une course : ± 4 s/km autour.
  if (paceSec)
    return [Math.round(1_000_000 / (paceSec + 4)), Math.round(1_000_000 / (paceSec - 4))];
  if (!profile.reference5kSec || intensity === "marche") return null;
  const p = paces(profile.reference5kSec, profile.goal);
  const range = intensity === "objectif" ? p.objectif : p[intensity];
  if (!range) return null;
  // Une allure (s/km) plus lente donne une vitesse plus basse : la borne basse vient de l'allure lente.
  return [Math.round(1_000_000 / range[1]), Math.round(1_000_000 / range[0])];
}

interface Step {
  wktStepName: string;
  notes?: string;
  exerciseCategory?: WorkoutStepMesg["exerciseCategory"];
  exerciseName?: number;
  durationType: "time" | "distance" | "open" | "repeatUntilStepsCmplt" | "reps";
  durationValue?: number;
  targetType: "speed" | "open";
  targetValue?: number;
  customTargetValueLow?: number;
  customTargetValueHigh?: number;
  intensity?: "active" | "rest" | "warmup" | "cooldown" | "recovery" | "interval";
}

function targetFor(
  profile: RunProfile,
  intensity: Intensity,
  paceSec?: number,
): Pick<Step, "targetType" | "targetValue" | "customTargetValueLow" | "customTargetValueHigh"> {
  const r = speedRange(profile, intensity, paceSec);
  return r
    ? {
        targetType: "speed",
        targetValue: 0,
        customTargetValueLow: r[0],
        customTargetValueHigh: r[1],
      }
    : { targetType: "open" };
}

/** Étapes FIT d'une séance de course ; `null` pour une séance sans course (renfo, vélo). */
export function workoutSteps(profile: RunProfile, week: Week, session: Session): Step[] | null {
  if (!session.impact) return null;
  const w = buildWorkout(profile, week, session);
  const steps: Step[] = [];
  w.blocks.forEach((b, i) => {
    const first = i === 0 && w.blocks.length > 1;
    const last = i === w.blocks.length - 1 && w.blocks.length > 1;
    const intensity: Step["intensity"] = first
      ? "warmup"
      : last
        ? "cooldown"
        : b.repeat > 1
          ? "interval"
          : "active";
    const name = b.label.slice(0, 15);
    if (b.workSec === 0) {
      // Test : à la distance de l'objectif quand elle est connue.
      const dist = TEST_DISTANCE_M[profile.goal];
      steps.push({
        wktStepName: "Test",
        durationType: dist ? "distance" : "open",
        durationValue: dist ? dist * 100 : undefined, // centimètres
        intensity: "active",
        ...targetFor(profile, b.intensity, b.paceSec),
      });
      return;
    }
    const start = steps.length;
    steps.push({
      wktStepName: name,
      durationType: "time",
      durationValue: b.workSec * 1000, // millisecondes
      intensity: b.intensity === "marche" ? "recovery" : intensity,
      ...targetFor(profile, b.intensity, b.paceSec),
    });
    if (b.repeat > 1) {
      if (b.recoverySec) {
        steps.push({
          wktStepName: b.recoveryIntensity === "marche" ? "Marche" : "Recup",
          durationType: "time",
          durationValue: b.recoverySec * 1000,
          intensity: "rest",
          ...targetFor(profile, b.recoveryIntensity ?? "endurance"),
        });
      }
      steps.push({
        wktStepName: `x${b.repeat}`,
        durationType: "repeatUntilStepsCmplt",
        durationValue: start, // revient à la première étape du bloc
        targetType: "open",
        targetValue: b.repeat,
      });
    }
  });
  return steps;
}

/**
 * Exercice Garmin (catégorie et numéro dans le catalogue FIT) pour nos exercices de renfo :
 * la montre affiche alors l'exercice et compte les répétitions. Sans correspondance, seul le
 * nom de l'étape s'affiche.
 */
const GARMIN_EXERCISE: Record<
  string,
  [category: NonNullable<WorkoutStepMesg["exerciseCategory"]>, name?: number]
> = {
  // Salle
  "Squat ou presse à cuisses": ["squat", 6],
  "Presse à cuisses": ["squat", 0],
  "Soulevé de terre roumain": ["deadlift", 23],
  "Hip thrust": ["hipRaise", 1],
  "Développé couché": ["benchPress", 1],
  "Tirage vertical ou tractions": ["pullUp", 13],
  "Rowing à la poulie": ["row", 18],
  "Leg curl": ["legCurl", 0],
  "Développé militaire": ["shoulderPress"],
  "Face pull": ["row"],
  "Mollets à la machine ou à la presse": ["calfRaise", 19],
  // Guide du coureur
  "Fente et rotation": ["warmUp", 48],
  "Cheville au mur": ["warmUp", 77],
  "Marche latérale avec élastique": ["bandedExercises", 24],
  "Fente bulgare": ["lunge", 18],
  "Soulevé de terre sur une jambe": ["deadlift", 14],
  "Descente contrôlée sur une jambe": ["squat", 45],
  "Nordic (ischios)": ["legCurl", 0],
  "Mollets assis avec disque": ["calfRaise", 7],
  "Descentes excentriques sur marche": ["calfRaise", 15],
  "Releveurs du pied avec élastique": ["calfRaise", 8],
  "Copenhague (adducteurs)": ["plank", 74],
  "Gainage latéral avec élévation de jambe": ["plank", 80],
  "Pallof press avec élastique": ["chop", 10],
  Planche: ["plank", 43],
  "Sautillements chevilles (pogo)": ["cardio", 6],
  "Sauts unipodaux (cloche-pied)": ["plyo", 17],
  "Montées sur pointes": ["calfRaise", 18],
  "Abduction couché sur le côté": ["hipStability", 21],
  "Dead bug": ["hipStability", 1],
  "Pont fessier": ["hipRaise", 11],
  "Bird dog": ["core"],
  "Pied court et serviette": ["warmUp"],
  // Blocs haut / bas
  "Mollets excentriques sur une marche": ["calfRaise", 15],
  "Squat au poids du corps": ["squat", 61],
  "Fentes arrière": ["lunge", 82],
  "Pont fessier sur une jambe": ["hipRaise", 30],
  "Gainage planche": ["plank", 43],
  "Gainage latéral": ["plank", 66],
  Pompes: ["pushUp"],
  "Pompes piquées": ["pushUp"],
  "Dips sur une chaise": ["tricepsExtension"],
  "Tirage avec élastique ou rowing sous une table": ["row"],
  Superman: ["hyperextension"],
  "Mobilité de cheville, genou au mur": ["warmUp", 77],
  "Ouverture de hanche en fente basse": ["warmUp", 49],
  "Rotation du buste en fente": ["warmUp", 48],
  "Chat-vache": ["warmUp"],
  "Équilibre sur une jambe": ["hipStability"],
  "Sauts à la corde ou petits bonds": ["cardio", 6],
};

/** « 8 à 10 par jambe » → 8 répétitions ; « 45 s » ou « 15 s par côté » → 45 ou 15 secondes. */
export function parseReps(reps: string): { reps: number } | { sec: number } | null {
  const sec = /^(\d+)\s*s\b/.exec(reps.trim());
  if (sec) return { sec: Number(sec[1]) };
  const n = /^(\d+)/.exec(reps.trim());
  return n ? { reps: Number(n[1]) } : null;
}

/** Repos entre les séries : 90 s en salle, 60 s au poids du corps. */
const restSec = (place: string | undefined) => (place === "salle" ? 90 : 60);

/** Étapes FIT d'une séance de renfo : chaque exercice, son repos, répété autant que de séries. */
export function strengthSteps(profile: RunProfile, week: Week, session: Session): Step[] | null {
  if (session.kind !== "renfo") return null;
  const w = buildWorkout(profile, week, session);
  const rest = restSec(w.place ?? session.place);
  const steps: Step[] = [];
  for (const e of w.exercises) {
    const bare = e.name.split(" · ").pop()!;
    const amount = parseReps(e.reps);
    const garmin = GARMIN_EXERCISE[bare];
    const start = steps.length;
    steps.push({
      wktStepName: bare.slice(0, 30),
      notes: `${bare} : ${e.sets} × ${e.reps}. ${e.cue}`.slice(0, 50),
      ...(amount && "sec" in amount
        ? { durationType: "time" as const, durationValue: amount.sec * 1000 }
        : amount
          ? { durationType: "reps" as const, durationValue: amount.reps }
          : { durationType: "open" as const }),
      targetType: "open",
      intensity: "active",
      ...(garmin
        ? {
            exerciseCategory: garmin[0],
            ...(garmin[1] !== undefined ? { exerciseName: garmin[1] } : {}),
          }
        : {}),
    });
    if (e.sets > 1) {
      steps.push({
        wktStepName: "Repos",
        durationType: "time",
        durationValue: rest * 1000,
        targetType: "open",
        intensity: "rest",
      });
      steps.push({
        wktStepName: `x${e.sets}`,
        durationType: "repeatUntilStepsCmplt",
        durationValue: start,
        targetType: "open",
        targetValue: e.sets,
      });
    }
  }
  return steps;
}

/** Fichier FIT de l'entraînement, prêt à copier sur la montre ou à importer dans Garmin Connect. */
export function workoutFit(
  profile: RunProfile,
  week: Week,
  session: Session,
  name: string,
  now = new Date(),
): Uint8Array | null {
  const strength = session.kind === "renfo";
  const steps = strength
    ? strengthSteps(profile, week, session)
    : workoutSteps(profile, week, session);
  if (!steps?.length) return null;
  const encoder = new Encoder();
  const fileId: FileIdMesg = {
    type: "workout",
    manufacturer: "development",
    product: 1,
    timeCreated: now,
    serialNumber: 1,
  };
  encoder.onMesg(Profile.MesgNum.FILE_ID, fileId);
  const workout: WorkoutMesg = {
    ...(strength ? { sport: "training", subSport: "strengthTraining" } : { sport: "running" }),
    numValidSteps: steps.length,
    wktName: name.slice(0, 40),
  };
  encoder.onMesg(Profile.MesgNum.WORKOUT, workout);
  steps.forEach((s, i) => {
    const step: WorkoutStepMesg = { messageIndex: i, ...s };
    encoder.onMesg(Profile.MesgNum.WORKOUT_STEP, step);
  });
  return encoder.close();
}
