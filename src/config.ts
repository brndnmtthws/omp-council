/** Council configuration: the saved roster and budgets, named presets of them, and member model resolution. */
import * as path from "node:path";
import type { Api, Model } from "@oh-my-pi/pi-ai";
import type { ModelRegistry, Settings } from "@oh-my-pi/pi-coding-agent";
import { formatModelString, resolveCliModel } from "@oh-my-pi/pi-coding-agent/config/model-resolver";
import {
	formatModelSelectorValue,
	MAX_THINKING_SUFFIX_OPTIONS,
	splitThinkingSuffix,
} from "@oh-my-pi/pi-coding-agent/config/model-selector";
import type { ConfiguredThinkingLevel } from "@oh-my-pi/pi-coding-agent/utils/render-utils";
import { getSupportedEfforts } from "@oh-my-pi/pi-catalog/model-thinking";
import { getAgentDir, isEnoent, isRecord } from "@oh-my-pi/pi-utils";
import type { CouncilBudgets, CouncilParticipantSpec, ResolvedCouncilMember } from "./types";

/** A council setup: the roster plus optional budgets (absent = unlimited). */
export interface CouncilSetup {
	members: CouncilParticipantSpec[];
	maxRounds?: number;
	maxMinutes?: number;
	maxTokens?: number;
	maxCostUsd?: number;
}

/** What `/council` saves: the current setup, plus named presets `/councilpreset` switches between. */
export interface CouncilConfig extends CouncilSetup {
	/** Absent when no preset is saved. */
	presets?: Record<string, CouncilSetup>;
}

export const COUNCIL_BUDGET_KEYS = ["maxRounds", "maxMinutes", "maxTokens", "maxCostUsd"] as const;

export type CouncilBudgetKey = (typeof COUNCIL_BUDGET_KEYS)[number];

/** A member resolved to a model, before its agent id is allocated. */
export type CouncilMemberPlan = Omit<ResolvedCouncilMember, "agentId">;

const EFFORT_DETAILS: Record<ConfiguredThinkingLevel, { label: string; description: string }> = {
	auto: { label: "auto", description: "Auto-detect per prompt" },
	inherit: { label: "inherit", description: "Inherit session default" },
	off: { label: "off", description: "No reasoning" },
	minimal: { label: "min", description: "Very brief reasoning" },
	low: { label: "low", description: "Light reasoning" },
	medium: { label: "medium", description: "Moderate reasoning" },
	high: { label: "high", description: "Deep reasoning" },
	xhigh: { label: "xhigh", description: "Extended reasoning" },
	max: { label: "max", description: "Maximum reasoning the model supports" },
	persistent: { label: "persistent", description: "Sustained reasoning for long-running tasks" },
};

/** One choice in the `/council` effort picker and the selector it saves. */
export interface CouncilEffortOption {
	label: string;
	description: string;
	selector: string;
}

/** A saved member's effort choices and the option its selector currently names. */
export interface CouncilMemberEffortSelection {
	options: CouncilEffortOption[];
	currentIndex: number;
	currentLabel: string;
}

/**
 * Effort choices for a model: its default (bare selector), then auto, off, and
 * the model's supported efforts in order. A level whose suffix resolves to a
 * literal model variant is omitted, because the selector grammar prefers the
 * literal id. Empty when the model supports no selectable effort. `baseSelector`
 * lets a role alias or other hand-edited base stay in every generated selector.
 */
export function councilEffortOptions(
	model: Model<Api>,
	modelRegistry: Pick<ModelRegistry, "getAll" | "getAvailable">,
	settings: Settings,
	baseSelector = formatModelString(model),
): CouncilEffortOption[] {
	const efforts = getSupportedEfforts(model);
	if (efforts.length === 0) return [];
	const modelString = formatModelString(model);
	const options: CouncilEffortOption[] = [
		{
			label: "Model default",
			description: "Use the model's own default reasoning effort",
			selector: baseSelector,
		},
	];
	const levels: ConfiguredThinkingLevel[] = ["auto", "off", ...efforts];
	for (const level of levels) {
		const selector = formatModelSelectorValue(baseSelector, level);
		const resolved = resolveCliModel({ cliModel: selector, modelRegistry, settings });
		if (
			resolved.error ||
			!resolved.model ||
			formatModelString(resolved.model) !== modelString ||
			resolved.thinkingLevel !== level
		) {
			continue;
		}
		const { label, description } = EFFORT_DETAILS[level];
		options.push({ label, description, selector });
	}
	return options.length > 1 ? options : [];
}

/**
 * Effort choices for a saved member selector, plus the option its current
 * selector names. The suffix is explicit only when resolution confirms it, so
 * literal model ids ending in `:high` stay literal and role aliases keep their
 * own base. A hand-edited selector that names no option falls back to the
 * resolved level's label.
 *
 * @throws Error when the selector does not resolve to a model.
 */
export function councilMemberEffortSelection(
	selector: string,
	modelRegistry: Pick<ModelRegistry, "getAll" | "getAvailable">,
	settings: Settings,
): CouncilMemberEffortSelection {
	const trimmed = selector.trim();
	const resolved = resolveCliModel({ cliModel: trimmed, modelRegistry, settings });
	if (resolved.error || !resolved.model) {
		throw new Error(`Council member (${trimmed}): ${resolved.error ?? "model not found"}`);
	}
	const split = splitThinkingSuffix(trimmed, -1, MAX_THINKING_SUFFIX_OPTIONS);
	const explicitLevel = resolved.thinkingLevel !== undefined ? split.level : undefined;
	const base = explicitLevel !== undefined ? split.base : trimmed;
	const options = councilEffortOptions(resolved.model, modelRegistry, settings, base);
	const currentSelector = formatModelSelectorValue(base, explicitLevel);
	const currentIndex = options.findIndex(option => option.selector === currentSelector);
	const resolvedLabel = resolved.thinkingLevel ? EFFORT_DETAILS[resolved.thinkingLevel]?.label : undefined;
	const currentLabel = currentIndex >= 0 ? options[currentIndex]!.label : (resolvedLabel ?? "Model default");
	return { options, currentIndex, currentLabel };
}

/** `<agent dir>/council.json`, shared by every project. */
export function councilConfigPath(): string {
	return path.join(getAgentDir(), "council.json");
}

/** The saved configuration; a missing file is an empty roster. */
export async function readCouncilConfig(file = councilConfigPath()): Promise<CouncilConfig> {
	let raw: unknown;
	try {
		raw = await Bun.file(file).json();
	} catch (error) {
		if (isEnoent(error)) return { members: [] };
		throw new Error(`${file}: ${error instanceof Error ? error.message : String(error)}`);
	}
	return normalizeCouncilConfig(raw, file);
}

export async function writeCouncilConfig(config: CouncilConfig, file = councilConfigPath()): Promise<void> {
	await Bun.write(file, `${JSON.stringify(config, null, "\t")}\n`);
}

/** Validate a parsed config; `label` prefixes error messages. Zero budgets mean unlimited and are dropped. */
export function normalizeCouncilConfig(raw: unknown, label: string): CouncilConfig {
	if (!isRecord(raw)) throw new Error(`${label} must be a JSON object`);
	const config: CouncilConfig = normalizeCouncilSetup(raw, label, "");
	if (raw.presets === undefined) return config;
	if (!isRecord(raw.presets)) throw new Error(`${label}: "presets" must be an object`);
	const presets: Record<string, CouncilSetup> = {};
	for (const [name, entry] of Object.entries(raw.presets)) {
		if (!isValidCouncilPresetName(name)) {
			throw new Error(`${label}: preset name "${name}" must be a letter, then letters, digits, - or _`);
		}
		if (!isRecord(entry)) throw new Error(`${label}: "presets.${name}" must be an object`);
		presets[name] = normalizeCouncilSetup(entry, label, `presets.${name}.`);
	}
	if (Object.keys(presets).length > 0) config.presets = presets;
	return config;
}

/** Validate the roster and budgets of the config or of one preset; `prefix` locates them in the file. */
function normalizeCouncilSetup(raw: Record<string, unknown>, label: string, prefix: string): CouncilSetup {
	const members = raw.members ?? [];
	if (!Array.isArray(members)) throw new Error(`${label}: "${prefix}members" must be a list`);
	const setup: CouncilSetup = {
		members: members.map((entry, index) =>
			normalizeCouncilParticipant(entry, `${label}: ${prefix}members[${index}]`),
		),
	};
	for (const key of COUNCIL_BUDGET_KEYS) {
		const value = raw[key];
		if (value === undefined) continue;
		if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
			throw new Error(`${label}: "${prefix}${key}" must be a non-negative number`);
		}
		if (value > 0) setup[key] = value;
	}
	return setup;
}

/** Validate one member entry: a model selector string or `{ name?, model, persona? }`. */
export function normalizeCouncilParticipant(entry: unknown, label: string): CouncilParticipantSpec {
	if (typeof entry === "string") {
		const model = entry.trim();
		if (!model) throw new Error(`${label} is an empty model selector`);
		return { model };
	}
	if (!isRecord(entry)) {
		throw new Error(`${label} must be a model selector string or an object with a "model" field`);
	}
	const { name, model, persona } = entry;
	if (typeof model !== "string" || !model.trim()) {
		throw new Error(`${label} needs a non-empty "model" selector`);
	}
	if (name !== undefined && (typeof name !== "string" || !name.trim())) {
		throw new Error(`${label} "name" must be a non-empty string`);
	}
	if (persona !== undefined && typeof persona !== "string") {
		throw new Error(`${label} "persona" must be a string`);
	}
	const spec: CouncilParticipantSpec = { model: model.trim() };
	if (typeof name === "string") spec.name = name.trim();
	if (persona?.trim()) spec.persona = persona.trim();
	return spec;
}

/** Engine budgets from a saved setup. */
export function resolveCouncilBudgets(setup: CouncilSetup): CouncilBudgets {
	const budgets: CouncilBudgets = {};
	if (setup.maxRounds) budgets.maxRounds = setup.maxRounds;
	if (setup.maxMinutes) budgets.maxDurationMs = Math.round(setup.maxMinutes * 60_000);
	if (setup.maxTokens) budgets.maxTokens = setup.maxTokens;
	if (setup.maxCostUsd) budgets.maxCostUsd = setup.maxCostUsd;
	return budgets;
}

/** Preset names: a letter, then letters, digits, `-` or `_` (the rule model presets use). */
const PRESET_NAME_PATTERN = /^[a-zA-Z][\w-]*$/;

export function isValidCouncilPresetName(name: string): boolean {
	return PRESET_NAME_PATTERN.test(name);
}

/** Saved presets, sorted by name. */
export function councilPresets(config: CouncilConfig): [name: string, setup: CouncilSetup][] {
	return Object.entries(config.presets ?? {}).sort(([a], [b]) => a.localeCompare(b));
}

/** Preset `name`, if saved. Own keys only, so `constructor` and friends never resolve. */
export function getCouncilPreset(config: CouncilConfig, name: string): CouncilSetup | undefined {
	const { presets } = config;
	return presets && Object.hasOwn(presets, name) ? presets[name] : undefined;
}

/** First preset (by name) identical to the current setup: the same members in the same order, the same budgets. */
export function findActiveCouncilPreset(config: CouncilConfig): string | undefined {
	const current = copyCouncilSetup(config);
	return councilPresets(config).find(([, preset]) => Bun.deepEquals(preset, current))?.[0];
}

/**
 * Save the current setup as preset `name`, replacing any preset of that name.
 *
 * @throws Error for an invalid name, or a roster too small to convene.
 */
export function saveCouncilPreset(config: CouncilConfig, name: string): void {
	if (!isValidCouncilPresetName(name)) {
		throw new Error(`Invalid preset name "${name}": use a letter, then letters, digits, - or _`);
	}
	if (config.members.length < 2) {
		throw new Error(`A council preset needs at least two members (found ${config.members.length}).`);
	}
	config.presets = { ...config.presets, [name]: copyCouncilSetup(config) };
}

/** Make preset `name` the current setup: its members and budgets replace the current ones wholesale. */
export function applyCouncilPreset(config: CouncilConfig, name: string): boolean {
	const preset = getCouncilPreset(config, name);
	if (!preset) return false;
	for (const key of COUNCIL_BUDGET_KEYS) delete config[key];
	Object.assign(config, copyCouncilSetup(preset));
	return true;
}

/** Delete preset `name`; false when it is not saved. */
export function deleteCouncilPreset(config: CouncilConfig, name: string): boolean {
	const { presets } = config;
	if (!presets || !Object.hasOwn(presets, name)) return false;
	delete presets[name];
	if (Object.keys(presets).length === 0) delete config.presets;
	return true;
}

/** The roster and budgets alone, copied so editing the current setup never edits a preset, or back. */
function copyCouncilSetup(setup: CouncilSetup): CouncilSetup {
	const copy: CouncilSetup = { members: setup.members.map(member => ({ ...member })) };
	for (const key of COUNCIL_BUDGET_KEYS) {
		if (setup[key] !== undefined) copy[key] = setup[key];
	}
	return copy;
}

/**
 * Unique display names and ledger ids. A missing name falls back to the model
 * id without its `provider/` prefix and `:thinking` suffix; repeats get `-2`,
 * `-3`, … (compared case-insensitively). Ids are lower-case slugs.
 */
export function assignCouncilIdentities(
	entries: readonly { name?: string; modelId: string }[],
): { name: string; id: string }[] {
	const names = new Set<string>();
	const ids = new Set<string>();
	return entries.map(entry => {
		const base =
			entry.name?.trim() || entry.modelId.slice(entry.modelId.lastIndexOf("/") + 1).split(":")[0] || "member";
		let name = base;
		for (let n = 2; names.has(name.toLowerCase()); n++) name = `${base}-${n}`;
		names.add(name.toLowerCase());
		const slug =
			name
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, "-")
				.replace(/^-+|-+$/g, "") || "member";
		let id = slug;
		for (let n = 2; ids.has(id); n++) id = `${slug}-${n}`;
		ids.add(id);
		return { name, id };
	});
}

/** Resolve every participant to a model with credentials; requires at least two members. */
export function resolveCouncilMembers(
	specs: readonly CouncilParticipantSpec[],
	modelRegistry: ModelRegistry,
	settings: Settings,
): CouncilMemberPlan[] {
	if (specs.length < 2) {
		throw new Error(`A council needs at least two members (found ${specs.length}). Run /council to add members.`);
	}
	const resolved = specs.map(spec => {
		const who = `Council member "${spec.name ?? spec.model}"`;
		const result = resolveCliModel({ cliModel: spec.model, modelRegistry, settings });
		if (result.error || !result.model)
			throw new Error(`${who} (${spec.model}): ${result.error ?? "model not found"}`);
		if (!modelRegistry.hasConfiguredAuth(result.model)) {
			throw new Error(
				`${who} (${formatModelString(result.model)}): no credentials for provider ${result.model.provider}`,
			);
		}
		return { model: result.model, thinkingLevel: result.thinkingLevel };
	});
	const identities = assignCouncilIdentities(
		specs.map((spec, index) => ({ name: spec.name, modelId: resolved[index]!.model.id })),
	);
	return specs.map((spec, index) => {
		const { model, thinkingLevel } = resolved[index]!;
		const member: CouncilMemberPlan = { ...identities[index]!, model: formatModelString(model), modelRef: model };
		if (thinkingLevel !== undefined) member.thinking = thinkingLevel;
		if (spec.persona) member.persona = spec.persona;
		return member;
	});
}
