import type { Snapshot } from "@lyra-v2/protocol";
import type { ScreenConnection as Connection } from "@lyra-v2/protocol/screen";
import { useEffect, useRef, useState } from "react";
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
	const [connecting, setConnecting] = useState(false);
	const [error, setError] = useState("");
	const cancelled = useRef(false);
	useEffect(() => {
		cancelled.current = false;
		return () => {
			cancelled.current = true;
		};
	}, []);
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) {
					cancelled.current = true;
					close();
				}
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
						disabled={connecting}
						onClick={() => setConnection("network")}
					>
						Wi-Fi / network
					</Button>
					<Button
						variant={connection === "usb" ? "default" : "outline"}
						disabled={connecting || !supportedUsb}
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
									: "Connect the cable, enable USB debugging and approve this computer on the phone. Then tap View via USB."}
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
				{error && <p role="alert">{error}</p>}
				<Button
					style={{ flexShrink: 0 }}
					disabled={
						connecting || (connection === "usb" ? !supportedUsb : !peer?.online)
					}
					onClick={() =>
						run(async () => {
							setConnecting(true);
							setError("");
							try {
								if (connection === "usb") {
									await window.lyra.usb({ action: "autoConnect", peerId });
									const current = await window.lyra.command({
										action: "snapshot",
									});
									if (!current.usbPeers?.includes(peerId))
										throw Error(
											"USB is not ready. Connect and authorize your phone for USB debugging, or complete accessory setup below, then try again.",
										);
								}
								if (cancelled.current) return;
								await start(connection);
								close();
							} catch (e) {
								setError(e instanceof Error ? e.message : String(e));
							} finally {
								setConnecting(false);
							}
						})
					}
				>
					{connecting
						? "Connecting…"
						: `${mode === "view" ? "View" : "Share"} via ${connection === "usb" ? "USB" : "Wi-Fi / network"}`}
				</Button>
			</DialogContent>
		</Dialog>
	);
}
