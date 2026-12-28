/**
 * Works out an ad from a brief: what it is for, what happens in the recording, and the words. The shots
 * follow from those, so two apps with different features get different ads; there is no fixed storyboard.
 * What only a person or an agent can know, such as the words and what a change on the screen means, has to
 * be in the brief. What can be calculated is done here: which part of the recording each shot plays, how
 * long it has to be, where camera, phone and texts go. Every choice is listed and can be changed.
 */
import { z } from "zod";
import { DEFAULT_DEVICE_ID, momentSchema, normalizeScene, purposeSchema, safeZonePresetSchema, type MomentConfig, type SceneConfigV2Input } from "../scene/schema.js";
import { describeUnknownName } from "../scene/suggest.js";
import { critiqueScene, computeWcagContrastRatio as contrast, type CritiqueIssue } from "./critique.js";
import { ASPECT_RESOLUTIONS, listThemePresets } from "./guide.js";
import { analyzeRecording, type OmittedEvent, openRecording } from "./recording.js";
import { besideTitle, bigWord, camera, caption, endcard, isTall, NO_SHADOW, risingPhoneShot, title, view, wordShot, type Look } from "./storyboards.js";

type Shot = SceneConfigV2Input["shots"][number];
type Overlay = NonNullable<SceneConfigV2Input["overlays"]>[number];
type Vec3 = [number, number, number];
type Motion = NonNullable<Shot["motion"]>;

const words = z.string().min(1).max(80);
const strict = <T extends z.ZodRawShape>(shape: T) => z.strictObject(shape);

export const adBriefSchema = strict({
  purpose: purposeSchema,
  recording: strict({
    path: z.string().min(1),
    sha256: z.string().optional(),
    /** What happens in the recording, in the words of whoever has looked at it. */
    moments: z.array(momentSchema).max(12).default([]),
  }),
  aspect: z.enum(["9:16", "4:5", "1:1", "16:9"]).default("9:16"),
  /** Whose buttons to keep clear of. Without it, TikTok's for 9:16. */
  safeZone: safeZonePresetSchema.optional(),
  theme: z.enum(["apple_light", "midnight_dark", "warm_editorial", "neon_dynamic", "fintech_ice"]).default("apple_light"),
  /** The colour of the brand, for button, emphasis and word shots. */
  brandRgb: z.tuple([z.number().int().min(0).max(255), z.number().int().min(0).max(255), z.number().int().min(0).max(255)]).optional(),
  deviceId: z.string().min(1).default(DEFAULT_DEVICE_ID),
  /** `lively`: short words on the beat and cuts on half seconds. `calm`: longer shots and slower moves. */
  pace: z.enum(["lively", "calm"]).default("lively"),
  copy: strict({
    /** One to three very short texts to open with. */
    hook: z.array(words).max(3).default([]),
    /** What is annoying without the app. */
    problem: words.optional(),
    /** What the viewer gets, over the first whole view of the phone. */
    promise: words.optional(),
    /** The caption for each moment, by its id. "" for none. */
    moments: z.record(z.string(), z.string().max(80)).default({}),
    /** Facts for cards over a blurred phone. Only true ones. */
    facts: z.array(words).max(3).default([]),
    factsTitle: words.optional(),
    /** Short statements that fill the frame. */
    strengths: z.array(words).max(2).default([]),
    /** Over three phones that show different states of the app. */
    overview: words.optional(),
    name: words.optional(),
    cta: words.optional(),
  }).prefault({}),
  music: z.string().min(1).optional(),
  /** Longest ad wanted. Shots that a purpose does not need go first. */
  maxDurationSec: z.number().min(5).max(60).optional(),
  /** Another number gives other camera moves for the same brief. */
  variant: z.number().int().min(0).max(1000).default(0),
  /** What the creator wants for a shot, by the names in `decisions`. */
  choices: z.record(z.string(), z.string()).default({}),
  /** Shots to leave out. */
  without: z.array(z.string()).default([]),
});
export type AdBriefInput = z.input<typeof adBriefSchema>;
export type AdBrief = z.output<typeof adBriefSchema>;

export interface DirectorDecision {
  shotId: string;
  /** What the shot is for. */
  role: string;
  choice: string;
  /** What else the shot can be; put one of them in `choices` of the brief. */
  alternatives: string[];
  why: string;
  /** What the critique had against each choice that was tried. */
  tried: Array<{ choice: string; errors: string[]; warnings: string[] }>;
}

export interface DirectAdResult {
  /** Whether nothing is left to do but to confirm the moments. */
  ok: boolean;
  scene: SceneConfigV2Input;
  durationSec: number;
  decisions: DirectorDecision[];
  /** What the brief has to answer; nobody else can. */
  missing: string[];
  /** Left out or shortened, and why. */
  notes: string[];
  /** Seconds at which the picture cuts, for music and sound effects. */
  cutsSec: number[];
  issues: CritiqueIssue[];
}

/** One way to film a shot. Text times count from the start of the shot. */
interface Take {
  name: string;
  shot: Shot;
  texts: Array<Overlay & { fromSec?: number }>;
}
interface Plan {
  id: string;
  role: string;
  why: string;
  takes: Take[];
  /** The higher, the sooner it goes when the ad is too long. 0 stays. */
  optional: number;
}

const HOLD_BEAT_SEC = 0.5;
/** Without the change itself a viewer does not see that something has happened. */
const BEFORE_RESULT_SEC = 0.5;
const RESULT_SEC: Record<AdBrief["pace"], number> = { lively: 2, calm: 2.5 };
/** An action that takes longer than this is played faster, but never more than twice as fast. */
const LONGEST_ACTION_SEC: Record<AdBrief["pace"], number> = { lively: 3, calm: 4 };
/** Time for the camera to come close and rest before the action. */
const ARRIVE_SEC = 0.8;
/** From this share of the screen on, a close-up would show no more than the whole phone. */
const LARGE_AREA = 0.45;
const SMALL_AREA = 0.2;
/** Actions this close together, at nearly the same place, are one. */
const SAME_ACTION_GAP_SEC = 0.6;
/** Words per second that are comfortable to read while something moves; the critique warns above 4. */
const WORDS_PER_SEC = 3;

const round = (value: number): number => Number(value.toFixed(3));
const plain = (text: string): string => text.replaceAll("*", "");
const readingSec = (text: string): number => plain(text).split(/\s+/).filter(Boolean).length / WORDS_PER_SEC;

interface Beat {
  kind: "action" | "result";
  moments: MomentConfig[];
  fromSec: number;
  toSec: number;
  rect?: [number, number, number, number] | undefined;
}

/** The moments in the order of the recording; actions that belong together become one. */
function beatsOf(moments: MomentConfig[], endSec: number, size: { width: number; height: number }): Beat[] {
  const beats: Beat[] = [];
  for (const moment of [...moments].sort((a, b) => a.startSec - b.startSec)) {
    const beat: Beat = { kind: moment.kind, moments: [moment], fromSec: moment.startSec, toSec: Math.min(endSec, moment.endSec ?? endSec), rect: moment.rect };
    const last = beats.at(-1);
    if (last?.kind === "action" && beat.kind === "action" && last.rect && beat.rect && beat.fromSec - last.toSec <= SAME_ACTION_GAP_SEC) {
      const [a, b] = [last.rect, beat.rect];
      const [x, y] = [Math.min(a[0], b[0]), Math.min(a[1], b[1])];
      const both: [number, number, number, number] = [x, y, Math.max(a[0] + a[2], b[0] + b[2]) - x, Math.max(a[1] + a[3], b[1] + b[3]) - y];
      if ((both[2] * both[3]) / (size.width * size.height) < LARGE_AREA / 2) {
        Object.assign(last, { moments: [...last.moments, moment], toSec: Math.max(last.toSec, beat.toSec), rect: both });
        continue;
      }
    }
    beats.push(beat);
  }
  return beats;
}

/** Camera moves that end on the whole phone beside its title, turned by `restYaw`. `sec` is the length of the shot. */
function wholeMoves(look: Look, sec: number, lean: 1 | -1, restYaw?: number): Array<{ name: string; motion: Motion; settledSec: number }> {
  const at = (distance: number) => besideTitle(look, distance);
  const settle = Math.min(0.9, sec * 0.45);
  return [
    { name: "pull back from the detail", settledSec: settle, motion: camera(
      view(0, [-10, lean * 12, lean * 7], 0.24, [0.004, 0], "linear"), view(settle, [2, -lean * 8, 0], 0.4, at(0.4), "ease_out_cubic"), view(sec, [2, restYaw === undefined ? lean * 2 : -lean * restYaw, 0], 0.385, at(0.385), "ease_in_out_sine")) },
    { name: "swing around", settledSec: settle, motion: camera(
      view(0, [6, lean * 46, lean * 8], 0.42, at(0.42), "linear", [lean * 0.03, -0.01, 0]), view(settle, [4, lean * Math.max(14, (restYaw ?? 0) + 4), lean * 2], 0.4, at(0.4), "ease_out_cubic"), view(sec, [2, lean * (restYaw ?? 5), 0], 0.385, at(0.385), "ease_in_out_sine")) },
    { name: "tip up from below", settledSec: settle, motion: camera(
      view(0, [-40, lean * 10, lean * 20], 0.38, at(0.38), "linear", [0, -0.05, 0]), view(settle, [-8, lean * 8, lean * 4], 0.395, at(0.395), "ease_out_cubic"), view(sec, [0, lean * (restYaw ?? 3), 0], 0.385, at(0.385), "ease_in_out_sine")) },
    { name: "push in slowly", settledSec: 0.3, motion: camera(
      view(0, [4, -lean * ((restYaw ?? 6) + 12), 0], 0.44, at(0.44), "linear"), view(sec, [2, -lean * (restYaw ?? 6), 0], 0.385, at(0.385), "ease_in_out_sine")) },
  ];
}

/** Before and after it the phone faces the viewer, so a step keeps it turned; shot after shot would look alike otherwise. */
const STEP_YAW_DEG = 18;

function revealMoves(look: Look, sec: number, lean: 1 | -1): Array<{ name: string; motion: Motion; settledSec: number }> {
  const at = (distance: number) => besideTitle(look, distance);
  return [
    { name: "spin from the back to the screen", settledSec: 1.4, motion: camera(
      view(0, [14, 128, 16], 0.19, [0.014, 0.05], "linear"), view(0.8, [6, 168, 5], 0.24, [0.004, 0.04], "ease_out_cubic"),
      view(1.6, [3, 344, -3], 0.4, at(0.4), "ease_in_out_cubic"), view(sec, [2, 353, -1], 0.385, at(0.385), "ease_in_out_sine")) },
    { name: "stand up from lying flat", settledSec: 1, motion: camera(
      view(0, [-66, lean * 18, lean * 34], 0.34, at(0.34), "linear", [0, -0.04, 0]), view(1.1, [-8, lean * 16, lean * 5], 0.4, at(0.4), "ease_out_cubic"),
      view(sec, [2, lean * 6, 0], 0.385, at(0.385), "ease_in_out_sine")) },
    { name: "sweep along the edge", settledSec: 1.2, motion: camera(
      view(0, [4, lean * 74, lean * 4], 0.2, [0, 0.03], "linear"), view(0.6, [4, lean * 58, lean * 4], 0.24, [0, 0.01], "ease_out_cubic"),
      view(1.4, [3, lean * 14, 0], 0.4, at(0.4), "ease_in_out_cubic"), view(sec, [2, lean * 5, 0], 0.385, at(0.385), "ease_in_out_sine")) },
  ];
}

const rotated = <T>(list: T[], by: number): T[] => list.map((_, i) => list[(i + by) % list.length]!);

/** Lengths a shot can have: on the beat when cuts follow music, else whole tenths. */
const lengthOf = (sec: number, pace: AdBrief["pace"]): number => (pace === "lively" ? Math.ceil(sec / HOLD_BEAT_SEC - 1e-6) * HOLD_BEAT_SEC : Math.ceil(sec * 10 - 1e-6) / 10);

interface Material {
  brief: AdBrief;
  look: Look;
  endSec: number;
  size: { width: number; height: number };
  missing: string[];
}

/** A text of the brief, or a marker that a final render refuses, and a question for whoever wrote the brief. */
function wordsFor({ missing }: Material, given: string | undefined, field: string, what: string): string {
  if (given !== undefined) return given;
  missing.push(`copy.${field}: ${what}`);
  return `[${what}]`;
}

function openingPlans(material: Material): Plan[] {
  const { brief: { copy, pace, purpose, variant, recording }, look } = material;
  const { theme } = look;
  const plans: Plan[] = [];
  const still = { path: recording.path, startSec: 0, endSec: 0.05 };
  const hooks = copy.hook.length > 0 ? copy.hook : [];
  if (pace === "lively") {
    hooks.forEach((text, i) => {
      const id = `word-${i + 1}`;
      plans.push({
        id, role: "opening", why: "Short words on the beat stop the scrolling; the phone still comes within two seconds.", optional: 0,
        takes: [{ name: "big word", shot: wordShot(id, Math.max(HOLD_BEAT_SEC, lengthOf(Math.min(1, readingSec(text) * 0.7), pace)), theme.ctaFillRgb), texts: [bigWord(look, id, text, theme.ctaTextRgb, i === 0 ? { enterAnimation: "none" } : {})] }],
      });
    });
  }
  const problem = copy.problem;
  if (problem !== undefined) {
    const sec = Math.max(1, lengthOf(readingSec(problem) + 0.2, pace));
    // The phones are dark, so they stand out only before something light.
    const behind: Vec3 = contrast(theme.ctaTextRgb, [0, 0, 0]) >= 10 ? theme.ctaTextRgb : [244, 245, 248];
    const ink: Vec3 = contrast(theme.ctaFillRgb, behind) >= 3 ? theme.ctaFillRgb : [12, 14, 20];
    plans.push({
      id: "problem", role: "problem", why: "Names what is annoying today, so that the promise means something.", optional: 2,
      takes: [{ name: "phone rises under the words", shot: risingPhoneShot(look, "problem", sec, behind), texts: [bigWord(look, "problem", problem, ink, { enterAnimation: "word_stagger", enterDurationSec: Math.min(0.45, sec / 2) })] }],
    });
  }
  const promise = pace === "calm" && hooks[0] !== undefined && copy.promise === undefined ? hooks[0] : wordsFor(material, copy.promise, "promise", "what the viewer gets, in 3 to 8 words");
  const moves = rotated(revealMoves(look, 0, 1), variant + (purpose === "tutorial" ? 1 : 0));
  plans.push({
    id: "reveal", role: "reveal", optional: 0,
    why: purpose === "tutorial" ? "Shows the whole phone and says what the viewer will be able to do." : "First clear view of the product, with the benefit beside it.",
    takes: moves.map(({ name, settledSec }) => {
      const sec = lengthOf(Math.max(2.5, settledSec + readingSec(promise) + 0.3), pace);
      const { motion } = revealMoves(look, sec, variant % 2 ? -1 : 1).find((move) => move.name === name)!;
      return { name, shot: { id: "reveal", durationSec: sec, shadow: NO_SHADOW, motion, screenSegment: still }, texts: [{ ...title(look, "reveal", promise), fromSec: settledSec }] };
    }),
  });
  return plans;
}

/** Shots for what happens in the recording. No part of it plays twice, and waiting times are cut out. */
function momentPlans(material: Material): Plan[] {
  const { brief, look, endSec, size } = material;
  const { copy, pace, variant, recording: { path } } = brief;
  const beats = beatsOf(brief.recording.moments, endSec, size);
  let playedTo = 0;
  return beats.map((beat, i): Plan => {
    const first = beat.moments[0]!;
    const id = `${beat.kind === "action" ? "step" : "result"}-${first.id}`;
    const texts = beat.moments.map((moment) => wordsFor(material, copy.moments[moment.id], `moments.${moment.id}`, `caption for "${moment.expect ?? moment.id}"`)).filter(Boolean);
    const text = texts.join("\n");
    const lean = (i + variant) % 2 ? -1 : 1;
    const area = beat.rect ? (beat.rect[2] * beat.rect[3]) / (size.width * size.height) : 1;
    const next = beats[i + 1];
    // The change to the next moment belongs to the next shot.
    const until = round(Math.max(beat.kind === "action" ? beat.toSec : beat.fromSec + 0.05, Math.min(endSec, next ? next.fromSec - BEFORE_RESULT_SEC : endSec)));
    const length = beat.toSec - beat.fromSec;
    const rate = beat.kind === "action" ? round(Math.min(2, Math.max(1, length / LONGEST_ACTION_SEC[pace]))) : 1;
    const lead = beat.kind === "action" ? ARRIVE_SEC * rate : BEFORE_RESULT_SEC;
    const startSec = round(Math.min(beat.fromSec, Math.max(playedTo, beat.fromSec - lead)));
    /** Where the recording starts to move, so that the camera is there first. */
    const playAtSec = round(Math.max(0, (beat.kind === "action" ? ARRIVE_SEC : BEFORE_RESULT_SEC + 0.2) - (beat.fromSec - startSec) / rate));
    const reachedSec = playAtSec + (beat.fromSec - startSec) / rate;
    const needSec = beat.kind === "action"
      ? reachedSec + length / rate + 0.4
      : reachedSec + Math.max(RESULT_SEC[pace], ...beat.moments.map((moment) => moment.minVisibleSec ?? 0), Math.min(4, readingSec(text) + 0.6));
    const sec = lengthOf(Math.max(1.5, needSec), pace);
    const segment = { path, startSec, ...(until < endSec - 0.02 && until > startSec ? { endSec: until } : {}), ...(playAtSec > 0 ? { playAtSec } : {}), ...(rate !== 1 ? { playbackRate: rate } : {}) };
    playedTo = Math.max(playedTo, Math.min(until, startSec + (sec - playAtSec) * rate));

    const close = (name: string, tilt: "left" | "right" | "none"): Take[] => (beat.rect ? [{
      name,
      shot: {
        id, durationSec: sec, shadow: NO_SHADOW, motion: { preset: "focus_zoom" }, screenSegment: segment,
        action: { startSec: beat.fromSec, endSec: round(beat.kind === "action" ? beat.toSec : Math.min(beat.toSec, beat.fromSec + 1)), rect: beat.rect, tilt },
      },
      texts: text ? [caption(look, id, text)] : [],
    }] : []);
    const closeUps = [...close(`close-up, leaning ${lean > 0 ? "left" : "right"}`, lean > 0 ? "left" : "right"), ...close(`close-up, leaning ${lean > 0 ? "right" : "left"}`, lean > 0 ? "right" : "left"), ...close("close-up, upright", "none")];
    const wholes = rotated(wholeMoves(look, sec, lean, beat.kind === "action" ? STEP_YAW_DEG : undefined), i > 0 && beats[i - 1]!.kind === "action" ? 0 : i + variant).map(({ name, motion, settledSec }): Take => ({
      name, shot: { id, durationSec: sec, shadow: NO_SHADOW, motion, screenSegment: segment }, texts: text ? [{ ...title(look, id, text), fromSec: Math.min(settledSec, sec / 2) }] : [],
    }));
    const closeFirst = beat.kind === "action" ? area < LARGE_AREA : area < SMALL_AREA;
    return {
      id, optional: 0, role: beat.kind, takes: closeFirst ? [...closeUps, ...wholes] : [...wholes, ...closeUps],
      why: beat.kind === "action"
        ? `${closeFirst ? "The place takes only " + Math.round(area * 100) + "% of the screen, so the camera comes close" : "It fills much of the screen, so the whole phone is shown"}${rate > 1 ? `; ${length.toFixed(1)} s of it play ${rate.toFixed(2)} times as fast` : ""}.`
        : `${closeFirst ? "The result is small, so the camera stays close" : "The camera goes back, so that the result is seen as a whole"}, and it stays for ${(sec - reachedSec).toFixed(1)} s.`,
    };
  });
}

function supportPlans(material: Material): Plan[] {
  const { brief: { copy, pace, variant, recording }, look, endSec } = material;
  const { theme } = look;
  const plans: Plan[] = [];
  const held = (timeSec: number) => {
    const startSec = round(Math.max(0, Math.min(endSec - 0.1, timeSec)));
    return { path: recording.path, startSec, endSec: round(startSec + 0.05) };
  };
  const result = [...recording.moments].reverse().find((moment) => moment.kind === "result");
  const shown = held(result ? result.startSec + 0.3 : endSec);
  if (copy.facts.length > 0) {
    const sec = lengthOf(1.2 + copy.facts.length * 0.5 + Math.max(...copy.facts.map(readingSec)), pace);
    const side = !look.portrait;
    plans.push({
      id: "facts", role: "facts", why: "True facts on cards; the phone goes out of focus so that they can be read.", optional: 3,
      takes: rotated(wholeMoves(look, sec, variant % 2 ? 1 : -1), 2 + variant).map(({ name, motion, settledSec }) => ({
        name,
        shot: { id: "facts", durationSec: sec, shadow: NO_SHADOW, motion, screenSegment: shown, blurKeyframes: [{ timeSec: 0, value: 0 }, { timeSec: settledSec, value: 0 }, { timeSec: settledSec + 0.4, value: 14 }] },
        texts: [
          ...(copy.factsTitle ? [title(look, "facts", copy.factsTitle)] : []),
          ...copy.facts.map((text, i): Take["texts"][number] => ({
            id: `fact-${i + 1}`, kind: "callout", shotId: "facts", text, fromSec: settledSec + 0.2 + i * 0.4, fontSizePx: 44, elevationShadow: true, allowScreenOverlap: true,
            anchor: { xRatio: side ? 0.72 : 0.5, yRatio: (side ? 0.5 : 0.6) + (i - (copy.facts.length - 1) / 2) * (side ? 0.2 : look.aspect > 0.7 ? 0.15 : 0.1) }, maxWidthRatio: side ? 0.42 : 0.8,
            enterAnimation: "spring_pop", enterDurationSec: 0.4, exitAnimation: "none",
          })),
        ],
      })),
    });
  }
  copy.strengths.forEach((text, i) => {
    const id = `strength-${i + 1}`;
    const [fill, ink] = i % 2 ? [theme.ctaTextRgb, theme.ctaFillRgb] : [theme.ctaFillRgb, theme.ctaTextRgb];
    plans.push({ id, role: "strength", why: "A change of colour and pace between the shots of the app.", optional: 4, takes: [{ name: "big word", shot: wordShot(id, Math.max(1, lengthOf(readingSec(text), pace)), fill), texts: [bigWord(look, id, text, ink)] }] });
  });
  if (copy.overview !== undefined) {
    const text = copy.overview;
    const sec = lengthOf(Math.max(2.5, readingSec(text) + 1), pace);
    const times = [0, recording.moments.find((moment) => moment.kind === "action")?.endSec ?? endSec / 2, result ? result.startSec + 0.3 : endSec];
    plans.push({ id: "overview", role: "overview", why: "Three states of the app side by side sum up what it does.", optional: 5, takes: [{ name: "three phones", shot: trio(look, sec, times.map(held)), texts: [{ ...title(look, "overview", text), fromSec: look.portrait ? 0 : 0.7 }] }] });
  }
  return plans;
}

/** Three phones, the last state in front. */
function trio(look: Look, sec: number, [left, right, front]: Array<{ path: string; startSec: number; endSec: number }>): Shot {
  const short = look.portrait && look.aspect > 0.7;
  const square = !look.portrait && look.aspect < 1.3;
  const side = (id: string, sign: 1 | -1, screenSegment: typeof left) => ({
    id, zIndex: 0, screenSegment,
    viewport: look.portrait ? { centerX: 0.5 - sign * 0.24, centerY: short ? 0.74 : 0.65, heightRatio: short ? 0.5 : 0.56 } : { centerX: square ? 0.75 - sign * 0.14 : 0.7 - sign * 0.14, centerY: 0.54, heightRatio: square ? 0.48 : 0.72 },
    motion: camera(
      view(0, [4, sign * 40, sign * 16], 0.4, [0, 0], "linear", [-sign * 0.12, -0.05, 0]),
      view(0.6, [3, sign * 20, sign * 8], 0.4, [0, 0], "ease_out_back"), view(sec, [3, sign * 14, sign * 6], 0.4, [0, 0], "ease_in_out_sine")),
  });
  return {
    id: "overview", durationSec: sec, shadow: NO_SHADOW,
    devices: [side("left", 1, left!), side("right", -1, right!), {
      id: "center", zIndex: 1, screenSegment: front!,
      viewport: look.portrait ? { centerX: 0.5, centerY: short ? 0.73 : 0.64, heightRatio: short ? 0.57 : 0.64 } : { centerX: square ? 0.75 : 0.7, centerY: 0.52, heightRatio: square ? 0.56 : 0.82 },
      motion: camera(
        view(0, [14, 0, 0], 0.4, [0, 0], "linear", [0, -0.2, 0]), view(0.5, [3, 0, 0], 0.4, [0, 0], "ease_out_cubic"), view(sec, [0, 0, 0], 0.4, [0, 0], "ease_in_out_sine")),
    }],
  };
}

/** Name and button, over the app as it is in the end. */
function endPlan(material: Material): Plan {
  const { brief: { copy, recording }, look, endSec, size } = material;
  const [name, cta] = [wordsFor(material, copy.name, "name", "name of the app"), wordsFor(material, copy.cta, "cta", "what to do now, in 2 to 5 words")];
  const { shot, overlays } = endcard(look);
  const texts = overlays.map((overlay) => ({ ...overlay, text: overlay.kind === "cta_pill" ? cta : name }));
  const result = [...recording.moments].reverse().find((moment) => moment.kind === "result");
  const startSec = round(Math.max(0, Math.min(endSec - 0.1, result ? result.startSec + 0.3 : endSec - 0.1)));
  // In a tall picture the phone runs out of the frame, so it stands further away when the result is low on its screen.
  const PHONE_M = 0.168;
  const resultEnds = result?.rect ? Math.min(1, (result.rect[1] + result.rect[3]) / size.height) : 0;
  const room = (isTall(look) ? 0.57 : 0.5) * 0.94;
  const distance = look.portrait ? Math.max(0.27, (0.01 + resultEnds * PHONE_M) / room / (2 * Math.tan((17 * Math.PI) / 180))) : 0.4;
  const height = 2 * distance * Math.tan((17 * Math.PI) / 180);
  const centre: [number, number] = look.portrait ? [0, height * (0.5 - (isTall(look) ? 0.43 : 0.5)) - 0.084] : [height * look.aspect * 0.22, 0];
  const at = { name: look.portrait ? { xRatio: 0.5, yRatio: isTall(look) ? 0.2 : 0.17 } : { xRatio: 0.27, yRatio: 0.4 }, button: look.portrait ? { xRatio: 0.5, yRatio: isTall(look) ? 0.325 : 0.35 } : { xRatio: 0.27, yRatio: 0.62 } };
  const withPhone: Take = {
    name: "name and button over the phone",
    shot: {
      id: "endcard", durationSec: shot.durationSec, shadow: NO_SHADOW, screenSegment: { path: recording.path, startSec, endSec: round(startSec + 0.05) },
      motion: camera(
        view(0, [10, -34, -10], distance, [0, 0], "linear", [centre[0], centre[1] - 0.09, 0]), view(0.8, [5, -17, -5], distance, [0, 0], "ease_out_cubic", [centre[0], centre[1], 0]),
        view(shot.durationSec, [4, -11, -3], distance, [0, 0], "ease_in_out_sine", [centre[0], centre[1] + 0.002, 0])),
    },
    texts: texts.map((overlay) => ({ ...overlay, anchor: overlay.kind === "cta_pill" ? at.button : at.name, ...(overlay.kind === "headline" ? { fontSizePx: look.portrait ? 128 : 110, maxWidthRatio: look.portrait ? 0.86 : 0.42 } : {}) })),
  };
  return { id: "endcard", role: "call to action", why: "Name and button, long enough to act on, with what the app has done still in sight.", optional: 0, takes: [withPhone, { name: "name and button only", shot, texts }] };
}

/** For videos that promise nothing about the app: the phone itself, and the app as it runs. */
function lookPlans(material: Material): Plan[] {
  const { brief: { recording, pace, variant }, look, endSec } = material;
  if (recording.moments.length > 0) return [];
  const sec = pace === "calm" ? 3.5 : 2.5;
  const lean = variant % 2 ? -1 : 1;
  const segment = (startSec: number) => ({ path: recording.path, startSec: round(Math.min(startSec, Math.max(0, endSec - 0.5))) });
  const glide: Take = { name: "glide over the screen", texts: [], shot: { id: "detail", durationSec: sec, shadow: NO_SHADOW, screenSegment: segment(0), motion: camera(view(0, [-12, lean * 18, lean * 9], 0.19, [lean * 0.008, 0.03], "linear"), view(sec, [-10, lean * 8, lean * 5], 0.172, [lean * 0.006, -0.03], "ease_in_out_sine")) } };
  return [
    { id: "detail", role: "look", why: "Close enough to see glass, edge and the letters of the app.", optional: 0, takes: [glide] },
    { id: "whole", role: "look", why: "The phone as a whole after the detail.", optional: 1, takes: rotated(wholeMoves(look, sec, lean), variant).map(({ name, motion }) => ({ name, texts: [], shot: { id: "whole", durationSec: sec, shadow: NO_SHADOW, motion, screenSegment: segment(sec) } })) },
  ];
}

/** Puts takes one after another; texts get their seconds of the video. */
function assemble(material: Material, plans: Plan[], picked: number[]): SceneConfigV2Input {
  const { brief, look: { theme } } = material;
  const shots: Shot[] = [];
  const overlays: Overlay[] = [];
  let at = 0;
  plans.forEach((plan, i) => {
    const { shot, texts } = plan.takes[picked[i]!]!;
    for (const { fromSec, ...text } of texts) overlays.push(fromSec === undefined ? text : { ...text, startSec: round(at + fromSec), endSec: round(at + shot.durationSec) });
    // Only new authored scenes get the inset. Existing projects retain their fit.
    const next = structuredClone(shot);
    for (const layer of [next, ...(next.devices ?? [])]) {
      for (const segment of [layer.screenSegment, layer.coverScreenSegment]) {
        if (segment && segment.fit === undefined) {
          segment.fit = "safe";
          segment.padRgb ??= [255, 255, 255];
        }
      }
    }
    shots.push(next);
    at += shot.durationSec;
  });
  return structuredClone({
    schemaVersion: "2.0", purpose: brief.purpose, deviceId: brief.deviceId, resolution: { ...ASPECT_RESOLUTIONS[brief.aspect] }, fps: 30, safeZone: brief.safeZone ?? (brief.aspect === "9:16" ? "tiktok" : "none"),
    lighting: { preset: theme.lightingPreset }, typographyPreset: theme.typographyPreset, background: theme.background, backgroundOrbs: theme.backgroundOrbs,
    recordings: [{ path: brief.recording.path, ...(brief.recording.sha256 ? { sha256: brief.recording.sha256 } : {}), moments: brief.recording.moments }],
    ...(brief.music ? { audio: { bgm: { path: brief.music } } } : {}),
    shots, overlays,
  } satisfies SceneConfigV2Input);
}

function themeOf(brief: AdBrief): Look["theme"] {
  const theme = listThemePresets().find(({ id }) => id === brief.theme)!;
  if (!brief.brandRgb) return theme;
  const { brandRgb } = brief;
  const inks: Vec3[] = [[255, 255, 255], [12, 14, 20]];
  // White where it reaches the 4.5:1 that WCAG AA asks of small letters, as most brands have it; else what reads better.
  const [onWhite, onDark] = inks.map((ink) => contrast(brandRgb, ink)) as [number, number];
  const ctaTextRgb = onWhite >= 4.5 || onWhite > onDark ? inks[0]! : inks[1]!;
  // Letters in the colour of the brand only where it can be read on the background; the critique measures the rest.
  const { background } = theme;
  const behind: Vec3[] = background.type === "solid" ? [background.rgb] : "innerRgb" in background ? [background.innerRgb, background.outerRgb] : [theme.scrimRgb];
  // WCAG AA asks 3:1 of large letters.
  const readable = behind.every((rgb) => contrast(brandRgb, rgb) >= 3);
  return { ...theme, ctaFillRgb: brief.brandRgb, ctaTextRgb, ...(readable ? { accentRgb: brief.brandRgb } : {}) };
}

/** These say nothing about how a shot is filmed: they wait for a person or agent. */
const NOT_ABOUT_TAKES = new Set<string>(["FONT_NOT_INSTALLED", "FONT_LACKS_CHARACTERS", "RECORDING_NOT_CONFIRMED", "PLACEHOLDER_TEXT", "MOMENT_UNRESOLVED", "MOMENT_MISSING", "MOMENT_LOOKS_WRONG", "MOMENT_WITHOUT_PLACE"]);
const MAX_ROUNDS = 9;

export interface DirectAdOptions {
  brief: AdBriefInput;
  /** Without a search each shot gets its first choice, which takes a second instead of half a minute. */
  search?: boolean;
}

const MOVED = ", caption moved";

/** A caption on what the app shows needs another place, not another camera: the same take once more, with it moved. */
function addMovedCaption(plan: Plan, at: number, issues: CritiqueIssue[]): void {
  const take = plan.takes[at]!;
  const moves = new Map(issues.flatMap(({ code, overlayId, fix }) => (code === "TEXT_COVERS_APP" && overlayId !== undefined && fix?.offsetYPx !== undefined ? [[overlayId, fix.offsetYPx] as const] : [])));
  const name = take.name + MOVED;
  if (moves.size === 0 || take.name.endsWith(MOVED) || plan.takes.some((other) => other.name === name)) return;
  plan.takes.splice(at + 1, 0, { ...take, name, texts: take.texts.map((text) => (moves.has(text.id) ? { ...text, offsetYPx: moves.get(text.id)! } : text)) });
}

export async function directAd({ brief: input, search = true }: DirectAdOptions): Promise<DirectAdResult> {
  const brief = adBriefSchema.parse(input);
  const opened = await openRecording(brief.recording.path);
  const { width, height } = ASPECT_RESOLUTIONS[brief.aspect];
  const material: Material = {
    brief, missing: [], endSec: opened.probe.timeline.endSec, size: { width: opened.width, height: opened.height },
    look: { theme: themeOf(brief), deviceId: brief.deviceId, portrait: height > width * 1.1, aspect: width / height },
  };
  const { missing } = material;
  const notes: string[] = [];
  const kinds = new Set(brief.recording.moments.map(({ kind }) => kind));
  if (brief.purpose === "tutorial" && !kinds.has("action")) missing.push("recording.moments: an action, because a tutorial shows how something is done");
  if ((brief.purpose === "tutorial" || brief.purpose === "feature_demo") && !kinds.has("result")) missing.push(`recording.moments: a result, because a ${brief.purpose} shows what the app has done`);

  let plans: Plan[] = [
    ...openingPlans(material), ...momentPlans(material), ...lookPlans(material), ...supportPlans(material), endPlan(material),
  ];
  for (const id of brief.without) {
    const plan = plans.find((candidate) => candidate.id === id);
    if (!plan) throw new Error(describeUnknownName("shot", id, plans.map((candidate) => candidate.id)));
    plans = plans.filter((candidate) => candidate !== plan);
    notes.push(`"${id}" is left out as the brief asks.`);
  }
  const lengthOfAll = () => plans.reduce((sum, { takes }) => sum + takes[0]!.shot.durationSec, 0);
  while (brief.maxDurationSec !== undefined && lengthOfAll() > brief.maxDurationSec) {
    const least = plans.reduce((worst, plan) => (plan.optional >= worst.optional ? plan : worst));
    if (least.optional === 0) {
      notes.push(`The ad takes ${lengthOfAll()} s, longer than the ${brief.maxDurationSec} s asked for, and everything left is needed: leave a moment out, or use a recording that gets to the result sooner.`);
      break;
    }
    plans = plans.filter((plan) => plan !== least);
    notes.push(`"${least.id}" (${least.role}) is left out to stay within ${brief.maxDurationSec} s.`);
  }

  for (const id of Object.keys(brief.choices)) if (!plans.some((plan) => plan.id === id)) throw new Error(describeUnknownName("shot", id, plans.map((plan) => plan.id)));
  const chosen = plans.map(({ id, takes }) => {
    const wanted = brief.choices[id];
    if (wanted === undefined) return undefined;
    const at = takes.findIndex((take) => take.name === wanted.replace(MOVED, ""));
    if (at < 0) throw new Error(describeUnknownName(`choice for shot "${id}"`, wanted, takes.map((take) => take.name)));
    return at;
  });
  const picked = chosen.map((at) => at ?? 0);
  const tried = plans.map((): DirectorDecision["tried"] => []);
  const scores = plans.map((): number[] => []);
  let scene = assemble(material, plans, picked);
  let issues: CritiqueIssue[] = [];
  const ownIssues = (plan: Plan, at: number, all: CritiqueIssue[]) => {
    const names = new Set(plan.takes[at]!.texts.map((text) => text.id));
    const moments = new Set(plan.role === "action" || plan.role === "result" ? brief.recording.moments.filter((moment) => plan.id.endsWith(`-${moment.id}`)).map((moment) => moment.id) : []);
    return all.filter((issue) => !NOT_ABOUT_TAKES.has(issue.code) && (issue.shotId === plan.id || (issue.overlayId !== undefined && names.has(issue.overlayId)) || (issue.shotId === undefined && issue.momentId !== undefined && moments.has(issue.momentId))));
  };
  if (search) {
    let at = [...picked];
    // After the first round only the shots that are still tried are looked at.
    let trying = plans.map(() => true);
    for (let turn = 0; turn < MAX_ROUNDS; turn++) {
      const kept = plans.flatMap((_, i) => (trying[i] ? [i] : []));
      const looked = await critiqueScene({ scene: assemble(material, kept.map((i) => plans[i]!), kept.map((i) => at[i]!)) });
      if (turn === 0) issues = looked.issues;
      const again = plans.map(() => false);
      const next = [...at];
      plans.forEach((plan, i) => {
        if (!trying[i]) return;
        const own = ownIssues(plan, at[i]!, looked.issues);
        const list = (severity: CritiqueIssue["severity"]) => own.filter((issue) => issue.severity === severity).map((issue) => issue.code);
        const [errors, warnings] = [list("error"), list("warning")];
        if (scores[i]![at[i]!] === undefined) tried[i]!.push({ choice: plan.takes[at[i]!]!.name, errors, warnings });
        scores[i]![at[i]!] = errors.length * 100 + warnings.length;
        addMovedCaption(plan, at[i]!, own);
        // What the creator has chosen stays, also with something against it; only its caption may move.
        const other = plan.takes.findIndex((take, k) => scores[i]![k] === undefined && (chosen[i] === undefined || take.name === plan.takes[chosen[i]!]!.name + MOVED));
        if (own.length > 0 && other >= 0) [next[i], again[i]] = [other, true];
      });
      if (!again.includes(true)) break;
      [at, trying] = [next, again];
    }
    plans.forEach((_, i) => {
      const known = scores[i]!.flatMap((score, k) => (score === undefined ? [] : [{ k, score }]));
      picked[i] = known.reduce((best, one) => (one.score < best.score ? one : best)).k;
    });
    const wanted = assemble(material, plans, picked);
    if (tried.some((all) => all.length > 1)) ({ issues } = await critiqueScene({ scene: wanted }));
    scene = wanted;
  }
  normalizeScene(scene);
  let sum = 0;
  const cutsSec = plans.slice(0, -1).map((_, i) => round((sum += plans[i]!.takes[picked[i]!]!.shot.durationSec)));
  return {
    ok: search && missing.length === 0 && issues.every((issue) => issue.severity === "warning" || issue.code === "RECORDING_NOT_CONFIRMED"),
    scene, durationSec: round(scene.shots.reduce((total, shot) => total + shot.durationSec, 0)),
    decisions: plans.map((plan, i) => ({ shotId: plan.id, role: plan.role, choice: plan.takes[picked[i]!]!.name, alternatives: plan.takes.map(({ name: other }) => other).filter((other) => other !== plan.takes[picked[i]!]!.name), why: plan.why, tried: tried[i]! })),
    missing, notes, cutsSec, issues,
  };
}

/**
 * A brief to start from: what changes in a recording, as moments to look at. Which of them matter and what
 * they mean has to be seen, so each carries an open point, and the words are left out.
 */
export async function draftBrief(recordingPath: string, purpose: AdBrief["purpose"] = "feature_demo"): Promise<AdBriefInput> {
  return (await draftFromRecording(recordingPath, purpose)).brief;
}

/** The same, with the changes that are not in the brief. A brief holds few, and the small ones left out can be the ones that matter. */
export async function draftFromRecording(recordingPath: string, purpose: AdBrief["purpose"] = "feature_demo"): Promise<{ brief: AdBriefInput; notInBrief: OmittedEvent[] }> {
  const { events, palette, omitted = [] } = await analyzeRecording({ videoPath: recordingPath, maxEvents: 12 });
  const moments: MomentConfig[] = events.map((event) => {
    const isResult = event.kind === "screen";
    return {
      id: event.id, kind: isResult ? "result" : "action", rect: event.rect,
      startSec: isResult ? event.endSec : event.startSec, ...(isResult ? {} : { endSec: event.endSec }),
      check: "Found by a computer. Look at it: does it matter, and is it an action or a result? Name it, narrow rect to what counts, and take this field out.",
    };
  });
  const brand = palette.accentRgb[0];
  return { brief: { purpose, recording: { path: recordingPath, moments }, ...(brand ? { brandRgb: brand } : {}), copy: { hook: [], moments: {} } }, notInBrief: omitted };
}
