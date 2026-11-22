import type { Snapshot } from "@lyra-v2/protocol";
import { useCallback, useEffect, useState } from "react";
import { Button } from "./ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "./ui/select";
export function UsbPanel({
	snapshot,
	selected,
	run,
}: {
	snapshot?: Snapshot;
	selected: string;
	run: (fn: () => Promise<unknown>) => void;
}) {
	const [devices, setDevices] = useState<
		{ serial: string; state: string; model: string; usb: boolean }[]
	>([]);
	const [accessories, setAccessories] = useState<
		{ id: string; vendor: number; product: number; accessory: boolean }[]
	>([]);
	const [accessoryId, setAccessoryId] = useState("");
	const [serial, setSerial] = useState("");
	const [routes, setRoutes] = useState<{ peerId: string; serial: string }[]>(
		[],
	);
	const refresh = useCallback(async () => {
		const result = await window.lyra.usb({ action: "list" });
		setDevices(result.devices);
		setRoutes(result.routes);
	}, []);
	useEffect(() => {
		let disposed = false;
		let timer: ReturnType<typeof setTimeout>;
		const poll = async () => {
			try {
				const result = await window.lyra.usb({ action: "list" });
				if (!disposed) {
					setDevices(result.devices);
					setRoutes(result.routes);
				}
			} catch {
				// A temporary ADB failure does not prove the cable was removed.
			} finally {
				if (!disposed && routes.length) timer = setTimeout(poll, 5000);
			}
		};
		void poll();
		return () => {
			disposed = true;
			clearTimeout(timer);
		};
	}, [routes.length]);
	const selectedPeer = snapshot?.peers.find((p) => p.device.id === selected);
	return (
		<section className="playback-panel">
			<h2>USB connection</h2>
			<p className="settings-note">
				Enable USB debugging and authorize this computer on your Android device.
				Choose its existing paired identity before connecting.
			</p>
			<div className="actions">
				<Button size="sm" variant="outline" onClick={() => run(refresh)}>
					Find USB devices
				</Button>
				{devices.length > 0 && (
					<Select value={serial} onValueChange={(v) => setSerial(v || "")}>
						<SelectTrigger aria-label="USB device">
							<SelectValue placeholder="Choose USB device" />
						</SelectTrigger>
						<SelectContent>
							{devices.map((d) => (
								<SelectItem
									key={d.serial}
									value={d.serial}
									disabled={!d.usb || d.state !== "device"}
								>
									{d.model} · {d.serial} · {d.state}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				)}
				<Button
					size="sm"
					variant="outline"
					disabled={!serial || selectedPeer?.device.platform !== "android"}
					onClick={() =>
						run(async () => {
							await window.lyra.usb({
								action: "connect",
								serial,
								peerId: selected,
							});
							await refresh();
						})
					}
				>
					Use USB
				</Button>
				<Button
					size="sm"
					variant="outline"
					disabled={!serial}
					onClick={() =>
						run(async () => {
							await window.lyra.usb({ action: "mirror", serial });
							await refresh();
						})
					}
				>
					Toggle scrcpy mirror
				</Button>
			</div>
			{routes.map((r) => (
				<div key={r.peerId} className="actions">
					<span>
						USB connected ·{" "}
						{snapshot?.peers.find((p) => p.device.id === r.peerId)?.device.name}
					</span>
					<Button
						size="sm"
						variant="outline"
						onClick={() =>
							run(async () => {
								await window.lyra.usb({
									action: "disconnect",
									peerId: r.peerId,
								});
								await refresh();
							})
						}
					>
						Disconnect USB
					</Button>
				</div>
			))}
			<details>
				<summary>Experimental accessory USB without debugging</summary>
				<p className="settings-note">
					Select only your Android device. This changes its USB mode and may
					require OS USB permissions or a compatible Windows driver. Pair the
					phone first. Approve Lyra on Android after switching.
				</p>
				<div className="actions">
					<Button
						size="sm"
						variant="outline"
						onClick={() =>
							run(async () =>
								setAccessories(
									(await window.lyra.usb({ action: "accessoryList" })).devices,
								),
							)
						}
					>
						Find accessory candidates
					</Button>
					{accessories.length > 0 && (
						<Select
							value={accessoryId}
							onValueChange={(v) => setAccessoryId(v || "")}
						>
							<SelectTrigger aria-label="Accessory USB device">
								<SelectValue placeholder="Choose Android USB device" />
							</SelectTrigger>
							<SelectContent>
								{accessories.map((d) => (
									<SelectItem key={d.id} value={d.id}>
										{d.id} · {d.vendor.toString(16)}:{d.product.toString(16)}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					)}
					<Button
						size="sm"
						variant="outline"
						disabled={
							!accessoryId || selectedPeer?.device.platform !== "android"
						}
						onClick={() =>
							run(() =>
								window.lyra.usb({
									action: "accessoryConnect",
									peerId: selected,
									id: accessoryId,
								}),
							)
						}
					>
						Use accessory USB
					</Button>
					<Button
						size="sm"
						variant="outline"
						onClick={() =>
							run(() => window.lyra.usb({ action: "accessoryDisconnect" }))
						}
					>
						Disconnect accessory
					</Button>
				</div>
			</details>
			<p className="settings-note">
				USB tunnels carry Android screen mirroring and original-media playback.
				To mirror this computer to Android, use Wi-Fi or enable USB tethering in
				Android settings. Lyra can use its network interface through the
				existing paired connection.
			</p>
		</section>
	);
}
