import { getWorkspace } from "@/lib/workspace";
import { SettingsView } from "./settings-view";
import { agentWorkspaces } from "@/lib/ai-agent/run";

export default async function SettingsPage() {
  const { workspace } = await getWorkspace();

  return (
    <SettingsView
      workspace={{
        id: workspace.id,
        name: workspace.name,
        hasApiKey: !!workspace.late_api_key_encrypted,
        hasAiKey: !!workspace.ai_api_key,
        globalKeywords: (workspace.global_keywords as string[]) ?? [],
        aiAgentMode:
          agentWorkspaces().includes(workspace.id) && process.env.GEMINI_API_KEY ? workspace.ai_agent_mode : null,
      }}
    />
  );
}
