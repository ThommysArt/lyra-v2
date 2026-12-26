export interface Device {
	id: string;
	name: string;
	key: string;
	fingerprint: string;
	address: string;
	platform: string;
	endpoints?: string[];
}
export interface Pairing {
	id: string;
	device: Device;
	outbound: boolean;
	approved: boolean;
	code: string;
}
export type ContentKind = "file" | "media" | "text" | "folder" | "app";
export const transferChannels = { wifi: "Wi-Fi / LAN", usb: "USB", tailscale: "Tailscale" } as const;
export type TransferChannel = keyof typeof transferChannels;
export interface RemoteFile {
	name: string;
	directory: boolean;
	size: number;
}
export interface RemoteFilePage {
	entries: RemoteFile[];
	next: string | null;
	root: string;
	grant: string;
	channel: TransferChannel;
}
export interface Transfer {
 kind?: ContentKind;
	id: string;
	peerId: string;
	name: string;
	size: number;
	hash: string;
	offset: number;
	state: string;
	direction: "send" | "receive";
	source?: string;
	destination?: string;
	error?: string;
	startedAt: number;
	bytesPerSecond?: number;
	metrics?: Record<string, number>;
	channel?: TransferChannel;
}
export interface EngineEvent {
	seq: number;
	kind: string;
	data: Record<string, unknown>;
}
export interface TransferHistory {
	instance: string;
	revision: number;
	total: number;
	transfers: Transfer[];
}
export interface PlaybackSession {
 id: string; peerId: string; direction: "send" | "receive"; title: string;
 status: "incoming" | "offered" | "loading" | "playing" | "paused" | "buffering" | "ended" | "error" | "stopped";
 position: number; duration: number; volume: number; revision: number; command: string;
 playWhenReady?: boolean; seekRevision?: number; seekPosition?: number;
 error: string; url?: string; mime?: string;
}
export interface Snapshot {
 usbPeers?: string[];
 playback?: PlaybackSession[];
	downloads?: string;
	protocol: number;
	device: Device;
	invite: string;
	peers: { device: Device; online: boolean; confirmed: boolean; autoApproveScreen?: boolean; filesAccess?: boolean; network?: { allowTailscale: boolean; endpoints: string[] } }[];
	nearby: Device[];
	pairings: Pairing[];
	transfers: Transfer[];
	autoAccept: boolean;
	autoTailscale?: boolean;
	events: EngineEvent[];
}
export type Command = Record<string, unknown> & { action: string };
export function bytes(value: number): string {
	if (value < 1024) return `${Math.round(value)} B`;
	const units = ["KB", "MB", "GB", "TB"];
	let n = value / 1024,
		i = 0;
	while (n >= 1024 && i < units.length - 1) {
		n /= 1024;
		i++;
	}
	return `${n.toFixed(n < 10 ? 1 : 0)} ${units[i]}`;
}

export function orderedTransfers(transfers: Transfer[]): Transfer[] {
	const rank = (t: Transfer) =>
		t.direction === "receive" && t.state === "offered"
			? 0
			: ["complete", "cancelled"].includes(t.state)
				? 2
				: 1;
	return [...transfers].sort(
		(a, b) =>
			rank(a) - rank(b) ||
			b.startedAt - a.startedAt ||
			b.id.localeCompare(a.id),
	);
}
export function transferSpeed(t: Transfer): string {
	const rate = Math.max(0, t.bytesPerSecond ?? 0);
	if (["sending", "receiving"].includes(t.state)) return `${bytes(rate)}/s`;
	return t.state === "complete" && rate > 0 ? `Avg ${bytes(rate)}/s` : "";
}

// Share performance evidence without invites, pairing keys, paths or file names.
export function transferDiagnostics(
	snapshot: Snapshot | undefined,
	label: string,
) {
	return JSON.stringify(
		{
			release: label,
			platform: snapshot?.device.platform,
			transfers: snapshot?.transfers.map((t) => ({
				direction: t.direction,
				size: t.size,
				offset: t.offset,
				state: t.state,
				bytesPerSecond: t.bytesPerSecond,
				metrics: t.metrics,
			})),
		},
		null,
		2,
	);
}
