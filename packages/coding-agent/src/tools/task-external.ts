import type { AgentTool, AgentToolContext, AgentToolResult, AgentToolUpdateCallback } from "@oh-my-pi/pi-agent-core";
import type { Static, TSchema } from "@oh-my-pi/pi-ai";

/**
 * OMP-native subagent spawning backed by a host-owned executor.
 *
 * The built-in `task` registry slot constructs this adapter, so tool selection,
 * validation, scheduling, and dispatch remain inside OMP. When it is present OMP
 * never constructs its own `TaskTool` and never runs agent discovery, so no
 * in-process child agent exists: the host owns child sessions, recursion depth,
 * fan-out caps, billing, and child events.
 *
 * Unlike the todo adapter, `concurrency` is forwarded from the delegate rather
 * than fixed, because the host decides per call — from the requested child class
 * — whether the spawn excludes the rest of the batch or runs alongside it.
 */
export class ExternalDurableTaskTool<TParameters extends TSchema, TDetails>
	implements AgentTool<TParameters, TDetails>
{
	readonly name: string;
	readonly label: string;
	readonly description: string;
	readonly parameters: TParameters;
	readonly approval: AgentTool<TParameters, TDetails>["approval"];
	readonly examples: AgentTool<TParameters, TDetails>["examples"];
	readonly strict: boolean | undefined;
	readonly concurrency: AgentTool<TParameters, TDetails>["concurrency"];
	readonly intent = "omit" as const;
	readonly loadMode = "essential" as const;
	readonly summary: string | undefined;

	readonly #delegate: AgentTool<TParameters, TDetails>;

	constructor(delegate: AgentTool<TParameters, TDetails>) {
		this.#delegate = delegate;
		this.name = delegate.name;
		this.label = delegate.label;
		this.description = delegate.description;
		this.parameters = delegate.parameters;
		this.approval = delegate.approval;
		this.examples = delegate.examples;
		this.strict = delegate.strict;
		this.summary = delegate.summary;
		this.concurrency = delegate.concurrency;
	}

	execute(
		toolCallId: string,
		params: Static<TParameters>,
		signal?: AbortSignal,
		onUpdate?: AgentToolUpdateCallback<TDetails, TParameters>,
		context?: AgentToolContext,
	): Promise<AgentToolResult<TDetails, TParameters>> {
		return this.#delegate.execute(toolCallId, params, signal, onUpdate, context);
	}
}
