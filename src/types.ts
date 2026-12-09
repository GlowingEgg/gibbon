export interface Identity {
  identityKey: string; projectKey: string; projectName: string; worktreePath: string;
  branch: string | null; headSha: string; gitDir: string;
}
export interface Environment extends Identity {
  id: string; alias: string | null; suggestedName: string | null; revision: number;
  primaryServiceId: string | null; createdAt: string; updatedAt: string; discovered?: boolean;
  removal?: { token: string; status: 'stopping' | 'failed'; error?: string };
}
export interface Binding { id: string; environmentId: string; registrationKey?: string; harness: string; createdAt: string; }
export interface Owner { pid: number; startIdentity: string; cwd: string; groupId?: number; }
export interface LaunchSpec { executable: string; args: string[]; cwd: string; }
export interface ManagedRun { pid: number; startIdentity: string; logPath: string; }
export interface Service {
  id: string; environmentId: string; serviceKey: string; displayName: string; generationId: string;
  url: string; owner: Owner | null; reportedOwnerPid: number | null; verification: 'verified' | 'unverified' | 'stale';
  health: 'unknown' | 'reachable' | 'unreachable' | 'stopped'; httpStatus: number | null;
  checkedAt: string | null; leaseExpiresAt: string | null; revision: number; discovered?: boolean;
  launch?: LaunchSpec | null; launchId?: string | null; managedRun?: ManagedRun | null;
  startup?: { token: string; status: 'starting' | 'failed'; logPath: string; error?: string } | null;
}
export interface Notice { id: string; sequence: number; environmentId: string; type: string; actor: string; timestamp: string; payload: unknown; }
export const capabilities = {
  registration: true, savedLaunchCommands: true, startPreviews: true, stopAndRemoveEntries: true, automaticLocalDiscovery: process.platform === 'darwin', durableInbox: true, canWriteConversationTitle: false,
  canDeliverLiveContext: false, canInjectNextInteractionContext: false,
  reason: 'Agents pull context through the skill, CLI, or MCP. Conversation title changes and unsolicited agent turns are not supported in this release.',
};
export const effectiveName = (e: Environment) => e.alias ?? e.suggestedName ?? e.branch ?? e.worktreePath.split('/').pop() ?? 'Worktree';
