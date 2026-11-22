import type { Snapshot } from "@lyra-v2/protocol";
import type { ScreenConnection as Connection } from "@lyra-v2/protocol/screen";
import { useState } from "react";
import { UsbPanel } from "./Usb";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";

export function ScreenConnection({
	snapshot,
	peerId,
	mode,
	close,
	start,
	run,
}: {
	snapshot: Snapshot;
	peerId: string;
	mode: "share" | "view";
	close: () => void;
	start: (connection: Connection) => Promise<void>;
	run: (fn: () => Promise<unknown>) => void;
}) {
	const [connection, setConnection] = useState<Connection>(
		mode === "view" && snapshot.usbPeers?.includes(peerId) ? "usb" : "network",
	);
	const peer = snapshot.peers.find((p) => p.device.id === peerId);
	const supportedUsb = mode === "view" && peer?.device.platform === "android";
	const usbReady = snapshot.usbPeers?.includes(peerId) === true;
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) close();
			}}
		>
			<DialogContent
				className="max-h-[85vh] sm:max-w-xl"
				style={{ display: "flex", flexDirection: "column" }}
			>
				<DialogHeader>
					<DialogTitle>
						{mode === "view"
							? `View ${peer?.device.name}'s screen`
							: `Share screen with ${peer?.device.name}`}
					</DialogTitle>
				</DialogHeader>
				<p>Choose how to carry the screen video.</p>
				<div className="actions">
					<Button
						variant={connection === "network" ? "default" : "outline"}
						onClick={() => setConnection("network")}
					>
						Wi-Fi / network
					</Button>
					<Button
						variant={connection === "usb" ? "default" : "outline"}
						disabled={!supportedUsb}
						onClick={() => setConnection("usb")}
					>
						USB cable
					</Button>
				</div>
				<div style={{ minHeight: 0, overflowY: "auto" }}>
					{!supportedUsb && (
						<p className="text-muted-foreground text-sm">
							USB currently mirrors an Android phone to this computer. Sharing
							this computer's screen uses Wi-Fi / network.
						</p>
					)}
					{connection === "usb" && supportedUsb && (
						<>
							<p role="status">
								{usbReady
									? "USB connected. Video will use the cable."
									: "Connect USB below. Video will not switch to Wi-Fi if USB is unavailable."}
							</p>
							<UsbPanel
								snapshot={snapshot}
								selected={peerId}
								fixedPeer
								run={run}
							/>
						</>
					)}
				</div>
				<Button
					style={{ flexShrink: 0 }}
					disabled={
						connection === "usb" ? !supportedUsb || !usbReady : !peer?.online
					}
					onClick={() =>
						run(async () => {
							await start(connection);
							close();
						})
					}
				>
					{mode === "view" ? "View" : "Share"} via{" "}
					{connection === "usb" ? "USB" : "Wi-Fi / network"}
				</Button>
			</DialogContent>
		</Dialog>
	);
}
