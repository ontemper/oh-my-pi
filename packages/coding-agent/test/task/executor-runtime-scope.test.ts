/**
 * Runtime-scope isolation. A host embedding several top-level sessions in one
 * process gives each its own AgentRuntimeScope; these tests pin the properties
 * that makes load-bearing:
 *
 *  - a scoped run adopts into its own registry/lifecycle, never the globals;
 *  - a same-id ref in another registry is never touched;
 *  - two scopes keep rosters, IRC routing, and lifecycle ownership disjoint;
 *  - the uninjected path still resolves to the process globals (CLI parity).
 *
 * The globals are asserted to stay EMPTY on the scoped paths — that is the
 * property a refactor silently breaks, and grepping for `.global()` would not
 * catch a reintroduced fallback behind a helper.
 */

import { afterEach, describe, expect, it } from "bun:test";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { AgentLifecycleManager } from "@oh-my-pi/pi-coding-agent/registry/agent-lifecycle";
import { AgentRegistry } from "@oh-my-pi/pi-coding-agent/registry/agent-registry";
import { AgentRuntimeScope } from "@oh-my-pi/pi-coding-agent/registry/agent-runtime-scope";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { finalizeSubagentLifecycle } from "@oh-my-pi/pi-coding-agent/task/executor";
import type { ToolSession } from "@oh-my-pi/pi-coding-agent/tools";
import { type CoordinationDetails, HubTool } from "@oh-my-pi/pi-coding-agent/tools/hub";

function makeSession(): AgentSession {
	return { dispose: async () => {} } as unknown as AgentSession;
}

function makeWorker(inbox: string[]): AgentSession {
	return {
		dispose: async () => {},
		deliverIrcMessage: async (message: { body: string }) => {
			inbox.push(message.body);
			return "injected" as const;
		},
	} as unknown as AgentSession;
}

function hubFor(scope: AgentRuntimeScope, agentId: string): HubTool {
	return new HubTool({
		cwd: "/tmp",
		hasUI: false,
		getSessionFile: () => null,
		getSessionSpawns: () => "*",
		settings: Settings.isolated(),
		getAgentId: () => agentId,
		agentRegistry: scope.registry,
		agentRuntimeScope: scope,
	} satisfies ToolSession);
}

describe("agent runtime scope", () => {
	afterEach(() => {
		AgentLifecycleManager.resetGlobalForTests();
		AgentRegistry.resetGlobalForTests();
	});

	it("pairs a registry with a lifecycle that manages it", () => {
		const scope = AgentRuntimeScope.create();
		expect(scope.lifecycle.manages(scope.registry)).toBe(true);
		// Distinct scopes share nothing.
		const other = AgentRuntimeScope.create();
		expect(other.registry).not.toBe(scope.registry);
		expect(other.lifecycle.manages(scope.registry)).toBe(false);
	});

	it("adopts an existing registry into a coherent scope", () => {
		const registry = new AgentRegistry();
		const scope = AgentRuntimeScope.create(registry);
		expect(scope.registry).toBe(registry);
		expect(scope.lifecycle.manages(registry)).toBe(true);
	});
});

describe("finalizeSubagentLifecycle registry scoping", () => {
	afterEach(() => {
		AgentLifecycleManager.resetGlobalForTests();
		AgentRegistry.resetGlobalForTests();
	});

	it("adopts kept-alive subagents into the injected registry/lifecycle pair, not the global one", async () => {
		const runtimeScope = AgentRuntimeScope.create();
		const { registry, lifecycle } = runtimeScope;
		const session = makeSession();
		registry.register({ id: "Scoped", displayName: "Scoped", kind: "sub", session, status: "running" });

		await finalizeSubagentLifecycle({
			id: "Scoped",
			session,
			aborted: false,
			keepAlive: true,
			isolated: false,
			agentIdleTtlMs: 0,
			reviveSession: null,
			agentRuntimeScope: runtimeScope,
		});

		expect(registry.get("Scoped")?.status).toBe("idle");
		expect(lifecycle.has("Scoped")).toBe(true);
		expect(AgentRegistry.global().get("Scoped")).toBeUndefined();
		expect(AgentLifecycleManager.global().has("Scoped")).toBe(false);
	});

	it("unregisters one-shot subagents from the injected registry only", async () => {
		const runtimeScope = AgentRuntimeScope.create();
		const { registry } = runtimeScope;
		const session = makeSession();
		registry.register({ id: "OneShot", displayName: "OneShot", kind: "sub", session, status: "running" });
		AgentRegistry.global().register({
			id: "OneShot",
			displayName: "OneShot",
			kind: "sub",
			session: makeSession(),
			status: "idle",
		});

		await finalizeSubagentLifecycle({
			id: "OneShot",
			session,
			aborted: false,
			keepAlive: false,
			isolated: false,
			agentIdleTtlMs: 0,
			reviveSession: null,
			agentRuntimeScope: runtimeScope,
		});

		expect(registry.get("OneShot")).toBeUndefined();
		// A same-id ref in a different registry (here: the global one) is untouched.
		expect(AgentRegistry.global().get("OneShot")?.status).toBe("idle");
	});

	it("keeps same-id agents, hub routing, and lifecycle ownership isolated across two scopes", async () => {
		const first = AgentRuntimeScope.create();
		const second = AgentRuntimeScope.create();
		const firstInbox: string[] = [];
		const secondInbox: string[] = [];
		const firstWorker = makeWorker(firstInbox);
		const secondWorker = makeWorker(secondInbox);
		first.registry.register({ id: "Main", displayName: "first main", kind: "main", session: makeSession() });
		first.registry.register({ id: "Worker", displayName: "first worker", kind: "sub", session: firstWorker });
		second.registry.register({ id: "Main", displayName: "second main", kind: "main", session: makeSession() });
		second.registry.register({ id: "Worker", displayName: "second worker", kind: "sub", session: secondWorker });

		const firstHub = hubFor(first, "Main");
		const secondHub = hubFor(second, "Main");
		const firstList = await firstHub.execute("first-list", { op: "list" });
		const secondList = await secondHub.execute("second-list", { op: "list" });
		expect((firstList.details as CoordinationDetails).peers?.map(peer => peer.displayName)).toEqual(["first worker"]);
		expect((secondList.details as CoordinationDetails).peers?.map(peer => peer.displayName)).toEqual([
			"second worker",
		]);

		await firstHub.execute("first-send", { op: "send", to: "Worker", message: "first only" });
		expect(firstInbox).toEqual(["first only"]);
		expect(secondInbox).toEqual([]);

		for (const [scope, worker] of [
			[first, firstWorker],
			[second, secondWorker],
		] as const) {
			await finalizeSubagentLifecycle({
				id: "Worker",
				session: worker,
				aborted: false,
				keepAlive: true,
				isolated: false,
				agentIdleTtlMs: 0,
				reviveSession: null,
				agentRuntimeScope: scope,
			});
		}

		// Releasing in one scope must not disturb the same id in the other.
		await first.lifecycle.release("Worker");
		expect(first.registry.get("Worker")).toBeUndefined();
		expect(second.registry.get("Worker")?.status).toBe("idle");
		expect(second.lifecycle.has("Worker")).toBe(true);
		await second.lifecycle.release("Worker");

		// Neither scope ever touched the process globals.
		expect(AgentRegistry.global().list()).toEqual([]);
	});

	it("defaults to the global registry/lifecycle when nothing is injected", async () => {
		const session = makeSession();
		AgentRegistry.global().register({ id: "Legacy", displayName: "Legacy", kind: "sub", session, status: "running" });

		await finalizeSubagentLifecycle({
			id: "Legacy",
			session,
			aborted: false,
			keepAlive: true,
			isolated: false,
			agentIdleTtlMs: 0,
			reviveSession: null,
		});

		expect(AgentRegistry.global().get("Legacy")?.status).toBe("idle");
		expect(AgentLifecycleManager.global().has("Legacy")).toBe(true);
	});
});
