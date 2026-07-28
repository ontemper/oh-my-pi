import { IrcBus } from "../irc/bus";
import { AgentLifecycleManager } from "./agent-lifecycle";
import { AgentRegistry } from "./agent-registry";

/**
 * Cohesive ownership boundary for task agents in one top-level session.
 *
 * Registry identity, park/revive lifecycle, and IRC routing must all describe
 * the *same* registry. Keeping them as three independent options makes the
 * mismatched configuration representable — a lifecycle managing registry A
 * wired onto a bus reading registry B — which is exactly the state
 * {@link AgentLifecycleManager.manages} exists to defend against. A scope makes
 * that state unconstructible: every scope satisfies
 * `scope.lifecycle.manages(scope.registry)`.
 *
 * Construct scoped runtimes through {@link create}; use {@link global} only for
 * the single-session CLI compatibility path.
 *
 * Scoping is orthogonal to the registry's ref-generation guards. Those compare
 * an expected {@link AgentRef} against whatever `registry.get(id)` returns, so
 * under a scope the lookup hits that scope's registry and a ref minted in
 * another scope simply fails to match — cross-scope containment holds by
 * construction, and the generation guard keeps working within each scope.
 */
export class AgentRuntimeScope {
	readonly registry: AgentRegistry;
	readonly lifecycle: AgentLifecycleManager;
	readonly irc: IrcBus;

	private constructor(registry: AgentRegistry, lifecycle: AgentLifecycleManager, irc: IrcBus) {
		this.registry = registry;
		this.lifecycle = lifecycle;
		this.irc = irc;
	}

	/**
	 * Create an isolated runtime scope for one embedded top-level session.
	 *
	 * Pass an existing `registry` to adopt it — the scope pairs it with a
	 * lifecycle and bus that manage exactly that registry, which is what a bare
	 * caller-supplied registry otherwise lacks.
	 */
	static create(registry: AgentRegistry = new AgentRegistry()): AgentRuntimeScope {
		const lifecycle = new AgentLifecycleManager(registry);
		return new AgentRuntimeScope(registry, lifecycle, new IrcBus(registry, lifecycle));
	}

	/** Process-global compatibility scope used by the CLI when no scope is injected. */
	static global(): AgentRuntimeScope {
		return new AgentRuntimeScope(AgentRegistry.global(), AgentLifecycleManager.global(), IrcBus.global());
	}
}
