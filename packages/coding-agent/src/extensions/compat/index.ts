/**
 * Compatibility with other harnesses, configured per profile by the `compat` section of profile.json:
 * their skills, prompt templates (slash commands) and MCP servers. The CLI loads it as a built-in
 * extension. Project files (`{project}/...`) load only in trusted projects.
 */

import { getAgentDir } from "../../config.ts";
import type { ExtensionFactory } from "../../core/extensions/types.ts";
import { readCompatConfig, resolveCompatPaths } from "../../szmelc/compat-config.ts";
import { readForeignMcpServers } from "../../szmelc/foreign-mcp.ts";

export function createCompatExtension(): ExtensionFactory {
	return (pi) => {
		pi.on("resources_discover", (event, ctx) => {
			const agentDir = getAgentDir();
			const config = readCompatConfig(agentDir);
			const trusted = ctx.isProjectTrusted();
			const usable = (entries: string[]) =>
				resolveCompatPaths(entries, event.cwd, agentDir)
					.filter((resolved) => trusted || !resolved.project)
					.map((resolved) => resolved.path);
			return { skillPaths: usable(config.skills), promptPaths: usable(config.prompts) };
		});

		pi.on("session_start", (_event, ctx) => {
			const agentDir = getAgentDir();
			const config = readCompatConfig(agentDir);
			const trusted = ctx.isProjectTrusted();
			const registered = new Set<string>();
			const warnings: string[] = [];
			for (const source of config.mcp) {
				for (const file of resolveCompatPaths([source.file], ctx.cwd, agentDir)) {
					if (file.project && !trusted) continue;
					const result = readForeignMcpServers(file.path, source.format, ctx.cwd, config.mcpExposure);
					warnings.push(...result.warnings);
					for (const server of result.servers) {
						// The first file naming a server wins, like the order of the compat list.
						if (registered.has(server.name)) continue;
						try {
							pi.registerMcpServer(server.name, server.config);
							registered.add(server.name);
						} catch (error) {
							warnings.push(error instanceof Error ? error.message : String(error));
						}
					}
				}
			}
			if (warnings.length > 0) {
				ctx.ui.notify(`compat: ${warnings.join("\n")}`, "warning");
			}
		});
	};
}

export default createCompatExtension();
