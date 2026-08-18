import { describe, expect, it } from "bun:test";
import type { AgentTool, AgentToolContext, AgentToolUpdateCallback } from "@oh-my-pi/pi-agent-core";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { TaskTool } from "@oh-my-pi/pi-coding-agent/task";
import type { ToolSession } from "@oh-my-pi/pi-coding-agent/tools";
import { BUILTIN_TOOLS, createTools, ExternalDurableTaskTool } from "@oh-my-pi/pi-coding-agent/tools";
import { type } from "arktype";

const spawnSchema = type({
	description: "string",
	prompt: "string",
	class: '"read_only" | "writing"',
});

type SpawnDetails = { sessionId: string };

function createSession(externalTaskTool?: AgentTool<typeof spawnSchema, SpawnDetails>): ToolSession {
	return {
		cwd: "/tmp/test",
		hasUI: false,
		getSessionFile: () => null,
		getSessionSpawns: () => "*",
		settings: Settings.isolated(),
		externalTaskTool: externalTaskTool as ToolSession["externalTaskTool"],
	};
}

function createDelegate(
	overrides: Partial<AgentTool<typeof spawnSchema, SpawnDetails>> = {},
): AgentTool<typeof spawnSchema, SpawnDetails> {
	return {
		name: "task",
		label: "Task",
		description: "Delegate an assignment to a durable child session.",
		summary: "Spawn a durable child session",
		parameters: spawnSchema,
		approval: "exec",
		examples: [{ description: "delegate a read", parameters: {} }],
		strict: true,
		async execute() {
			return { content: [{ type: "text", text: "done" }] };
		},
		...overrides,
	} as AgentTool<typeof spawnSchema, SpawnDetails>;
}

describe("ExternalDurableTaskTool", () => {
	it("replaces OMP's own task machinery and passes the host contract through untouched", async () => {
		const delegate = createDelegate();
		const tool = await BUILTIN_TOOLS.task(createSession(delegate));
		if (!tool) throw new Error("Expected built-in task tool");

		// A constructed TaskTool would mean OMP spawned its own in-process children
		// and ran agent discovery over the host's filesystem.
		expect(tool).toBeInstanceOf(ExternalDurableTaskTool);
		expect(tool).not.toBeInstanceOf(TaskTool);
		expect(tool.name).toBe("task");
		expect(tool.label).toBe("Task");
		expect(tool.description).toBe("Delegate an assignment to a durable child session.");
		expect(tool.summary).toBe("Spawn a durable child session");
		expect(tool.parameters).toBe(spawnSchema);
		expect(tool.approval).toBe("exec");
		expect(tool.examples).toBe(delegate.examples);
		expect(tool.strict).toBe(true);
		expect(tool.intent).toBe("omit");
		expect(tool.loadMode).toBe("essential");
	});

	it("keeps OMP's own task tool when no host executor is supplied", async () => {
		const tool = await BUILTIN_TOOLS.task(createSession());
		if (!tool) throw new Error("Expected built-in task tool");

		expect(tool).toBeInstanceOf(TaskTool);
		expect(tool).not.toBeInstanceOf(ExternalDurableTaskTool);
	});

	it("stays available past OMP's own recursion depth cap because the host owns depth", async () => {
		// The host caps child depth itself; keeping OMP's cap would silently drop the
		// slot for a session the host still considers allowed to spawn.
		const session = { ...createSession(createDelegate()), taskDepth: 9, restrictToolNames: true };
		const tools = await createTools(session, ["task"]);

		expect(tools.map(tool => tool.name)).toEqual(["task"]);
	});

	it("forwards a literal exclusive concurrency mode", async () => {
		const tool = await BUILTIN_TOOLS.task(createSession(createDelegate({ concurrency: "exclusive" })));

		expect(tool?.concurrency).toBe("exclusive");
	});

	it("forwards a literal shared concurrency mode", async () => {
		const tool = await BUILTIN_TOOLS.task(createSession(createDelegate({ concurrency: "shared" })));

		expect(tool?.concurrency).toBe("shared");
	});

	it("forwards a per-call concurrency resolver as the same function", async () => {
		// The host resolves exclusivity from the requested class, so replacing the
		// resolver with a fixed mode would either serialize a read-only fan-out or
		// let a writing child run beside other calls.
		const resolver = (args: { class?: "read_only" | "writing" }) =>
			args.class === "read_only" ? ("shared" as const) : ("exclusive" as const);
		const tool = await BUILTIN_TOOLS.task(createSession(createDelegate({ concurrency: resolver })));

		expect(tool?.concurrency).toBe(resolver);
		const forwarded = tool?.concurrency as typeof resolver;
		expect(forwarded({ class: "read_only" })).toBe("shared");
		expect(forwarded({ class: "writing" })).toBe("exclusive");
		expect(forwarded({})).toBe("exclusive");
	});

	it("forwards every execute argument in order and returns the host result untouched", async () => {
		const received: unknown[] = [];
		const hostResult = {
			content: [{ type: "text" as const, text: "child answered" }],
			details: { sessionId: "child-session-1" },
			isError: false,
		};
		const delegate = createDelegate({
			async execute(toolCallId, params, signal, onUpdate, context) {
				received.push(toolCallId, params, signal, onUpdate, context);
				onUpdate?.({ content: [{ type: "text", text: "spawning" }] });
				return hostResult;
			},
		});
		const tool = await BUILTIN_TOOLS.task(createSession(delegate));
		if (!tool) throw new Error("Expected built-in task tool");

		const params = { description: "read the repo", prompt: "summarize src", class: "read_only" };
		const controller = new AbortController();
		const updates: unknown[] = [];
		const onUpdate: AgentToolUpdateCallback<SpawnDetails> = update => {
			updates.push(update);
		};
		const context = { requestId: "req-1" } as unknown as AgentToolContext;

		const result = await tool.execute("call-1", params, controller.signal, onUpdate, context);

		expect(received).toEqual(["call-1", params, controller.signal, onUpdate, context]);
		expect(updates).toEqual([{ content: [{ type: "text", text: "spawning" }] }]);
		expect(result).toBe(hostResult);
		expect(result.details).toEqual({ sessionId: "child-session-1" });
	});
});
