import { Decoder, Stream } from "@garmin/fitsdk";
import { describe, expect, it } from "vitest";
import { VELO_TO_10K } from "@/engine/fixtures";
import { generatePlan } from "@/engine";
import { workoutFit, workoutSteps } from "./fit";

// Un profil qui court déjà : assez de volume pour avoir du fractionné en phase spécifique.
const profile = { ...VELO_TO_10K, reference5kSec: 1650, currentRunMinutes: 150 };
const plan = generatePlan(profile);
const find = (kind: string) => {
  for (const w of plan.weeks) {
    const s = w.sessions.find((x) => x.kind === kind);
    if (s) return { w, s };
  }
  throw new Error(kind);
};

function decode(bytes: Uint8Array) {
  const decoder = new Decoder(Stream.fromByteArray(Array.from(bytes)));
  expect(decoder.isFIT()).toBe(true);
  expect(decoder.checkIntegrity()).toBe(true);
  const { messages, errors } = decoder.read();
  expect(errors).toEqual([]);
  return messages as Required<typeof messages>;
}

describe("export Garmin (.FIT)", () => {
  it("écrit un fractionné valide : échauffement, répétitions avec récup, retour au calme", () => {
    const { w, s } = find("fractionne");
    const m = decode(
      workoutFit(profile, w, s, "Transio S9 Fractionné", new Date("2026-11-06T10:00:00Z"))!,
    );
    expect(m.fileIdMesgs[0].type).toBe("workout");
    expect(m.workoutMesgs[0]).toMatchObject({ sport: "running", wktName: "Transio S9 Fractionné" });
    const steps = m.workoutStepMesgs;
    expect(m.workoutMesgs[0].numValidSteps).toBe(steps.length);
    expect(steps[0]).toMatchObject({
      intensity: "warmup",
      durationType: "time",
      durationTime: 900,
    });
    expect(steps[1]).toMatchObject({
      intensity: "interval",
      durationTime: 120,
      targetType: "speed",
    });
    // 5:20–5:30 /km → 3,03 à 3,13 m/s
    expect(steps[1].customTargetSpeedLow).toBeCloseTo(3.03, 2);
    expect(steps[1].customTargetSpeedHigh).toBeCloseTo(3.125, 2);
    expect(steps[2]).toMatchObject({ intensity: "rest", durationTime: 90 });
    expect(steps[3]).toMatchObject({ durationType: "repeatUntilStepsCmplt", durationStep: 1 });
    expect(steps[3].repeatSteps).toBeGreaterThanOrEqual(4);
    expect(steps.at(-1)).toMatchObject({ intensity: "cooldown" });
  });

  it("met le test à la distance de l'objectif, et exporte le renfo en musculation", () => {
    const { w, s } = find("test");
    const steps = workoutSteps(profile, w, s)!;
    expect(steps.find((x) => x.wktStepName === "Test")).toMatchObject({
      durationType: "distance",
      durationValue: 1_000_000,
    });
    const r = find("renfo");
    expect(workoutSteps(profile, r.w, r.s)).toBeNull();
    expect(decode(workoutFit(profile, r.w, r.s, "x")!).workoutMesgs[0].sport).toBe("training");
  });

  it("laisse la cible ouverte sans temps de référence", () => {
    const { w, s } = find("endurance");
    const steps = workoutSteps(VELO_TO_10K, w, s)!;
    expect(steps.every((x) => x.targetType === "open")).toBe(true);
    decode(workoutFit(VELO_TO_10K, w, s, "Footing")!);
  });
});

describe("export Garmin des séances de renfo (.FIT)", () => {
  const guide = {
    ...VELO_TO_10K,
    keepOriginSport: false,
    strengthPerWeek: 3,
    strengthSplit: { salle: 2, maison: 1 },
  };
  const gplan = generatePlan(guide);
  const w = gplan.weeks[4];
  const at = (place: string) =>
    w.sessions.find((x) => x.kind === "renfo" && x.place === place && !x.light) ??
    w.sessions.find((x) => x.kind === "renfo" && x.place === place)!;

  it("écrit une séance de salle : musculation, exercices Garmin, reps, repos, séries", () => {
    const m = decode(workoutFit(guide, w, at("salle"), "Transio S5 Renfo salle")!);
    expect(m.workoutMesgs[0]).toMatchObject({
      sport: "training",
      subSport: "strengthTraining",
      wktName: "Transio S5 Renfo salle",
    });
    const steps = m.workoutStepMesgs;
    expect(m.workoutMesgs[0].numValidSteps).toBe(steps.length);
    // Squat : 6 répétitions (« 6 à 8 »), puis 90 s de repos, le tout répété.
    expect(steps[0]).toMatchObject({
      durationType: "reps",
      durationReps: 6,
      exerciseCategory: "squat",
      intensity: "active",
    });
    expect(steps[1]).toMatchObject({ intensity: "rest", durationType: "time", durationTime: 90 });
    expect(steps[2]).toMatchObject({ durationType: "repeatUntilStepsCmplt" });
  });

  it("écrit le jour dédié à la maison, avec les exercices tenus en secondes", () => {
    const m = decode(workoutFit(guide, w, at("maison"), "Transio S5 Renfo maison")!);
    const steps = m.workoutStepMesgs;
    const plank = steps.find((x) => x.exerciseCategory === "plank" && x.exerciseName === 43);
    expect(plank).toMatchObject({ durationType: "time", durationTime: 45 });
    const bulgarian = steps.find((x) => x.exerciseCategory === "lunge");
    expect(bulgarian).toMatchObject({ durationType: "reps", durationReps: 8 });
    expect(steps.find((x) => x.intensity === "rest")).toMatchObject({ durationTime: 60 });
  });
});
