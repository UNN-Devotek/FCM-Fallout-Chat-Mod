import { fcmGet } from "../../shared/client.js";

export const guildsListDef = {
  name: "fcm_guilds_list",
  description: "List live guilds in directory order (activity score, then members).",
  inputSchema: {
    type: "object" as const,
    properties: {},
    required: [],
  },
};

export async function guildsListHandler(
  _args: unknown,
): Promise<{ content: Array<{ type: "text"; text: string }> }> {
  const data = await fcmGet("/api/mcp/guilds");
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

export const usersSearchDef = {
  name: "fcm_users_search",
  description: "Search users by display name or username.",
  inputSchema: {
    type: "object" as const,
    properties: {
      q: {
        type: "string",
        description: "Search query",
      },
    },
    required: ["q"],
  },
};

export async function usersSearchHandler(
  args: unknown,
): Promise<{ content: Array<{ type: "text"; text: string }> }> {
  const { q } = args as { q: string };
  const data = await fcmGet("/api/mcp/users/search", { q });
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}
