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
	fixedPeer = false,
	run,
}: {
	snapshot?: Snapshot;
	fixedPeer?: boolean;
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
	const [phone, setPhone] = useState("");
	const [routes, setRoutes] = useState<{ peerId: string; serial: string }[]>(
		[],
	);
	const [accessory, setAccessory] = useState<{
		peerId: string;
		id: string;
	} | null>(null);
	const [operation, setOperation] = useState<"usb" | "accessory" | null>(null);
	const phones =
		snapshot?.peers.filter(
			(p) => p.confirmed && p.device.platform === "android",
		) ?? [];
	const peerId = fixedPeer
		? selected
		: (phones.find((p) => p.device.id === phone)?.device.id ??
			phones.find((p) => p.device.id === selected)?.device.id ??
			(phones.length === 1 ? phones[0].device.id : ""));
	const authorized = devices.filter((d) => d.usb && d.state === "device");
	const usbSerial =
		authorized.find((d) => d.serial === serial)?.serial ??
		(authorized.length === 1 ? authorized[0].serial : "");
	const name = (id: string) =>
		snapshot?.peers.find((p) => p.device.id === id)?.device.name ||
		"Android device";
	const refreshUsb = useCallback(async () => {
		const result = await window.lyra.usb({ action: "list" });
		setDevices(result.devices);
		setRoutes(result.routes);
	}, []);
	const refreshAccessory = useCallback(async () => {
		const result = await window.lyra.usb({ action: "accessoryList" });
		setAccessories(result.devices);
		setAccessory(result.connection);
	}, []);
	useEffect(() => {
		let disposed = false;
		let timer: ReturnType<typeof setTimeout>;
		const poll = async () => {
			// Accessory USB must still work when ADB is not installed.
			const [usbResult, accessoryResult] = await Promise.allSettled([
				window.lyra.usb({ action: "list" }),
				window.lyra.usb({ action: "accessoryList" }),
			]);
			if (disposed) return;
			if (usbResult.status === "fulfilled") {
				setDevices(usbResult.value.devices);
				setRoutes(usbResult.value.routes);
			}
			if (accessoryResult.status === "fulfilled") {
				setAccessories(accessoryResult.value.devices);
				setAccessory(accessoryResult.value.connection);
			}
			if (routes.length || accessory?.id) timer = setTimeout(poll, 5000);
		};
		void poll();
		return () => {
			disposed = true;
			clearTimeout(timer);
		};
	}, [routes.length, accessory?.id]);
	const operate = (mode: "usb" | "accessory", fn: () => Promise<unknown>) =>
		run(async () => {
			setOperation(mode);
			try {
				await fn();
			} finally {
				await Promise.allSettled([refreshUsb(), refreshAccessory()]);
				setOperation(null);
			}
		});
	return (
		<section className="playback-panel">
			<h2>USB connection</h2>
			<p className="settings-note">
				Paired phones connect automatically with USB debugging enabled. Use
				these controls to check the connection or change USB mode.
			</p>
			{!fixedPeer &&
				(phones.length ? (
					<Select value={peerId} onValueChange={(v) => setPhone(v || "")}>
						<SelectTrigger aria-label="Paired Android phone">
							<SelectValue placeholder="Choose paired Android phone">
								{peerId ? name(peerId) : undefined}
							</SelectValue>
						</SelectTrigger>
						<SelectContent>
							{phones.map((p) => (
								<SelectItem key={p.device.id} value={p.device.id}>
									{p.device.name}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				) : (
					<p className="settings-note">
						Pair your Android phone using Add device first.
					</p>
				))}
			<h3>USB debugging · Recommended</h3>
			<p className="settings-note">
				Enable USB debugging in Android's Developer options, connect the cable,
				and allow this computer on the phone. Use this option when USB debugging
				is already enabled.
			</p>
			<div className="actions">
				<Button
					size="sm"
					variant="outline"
					disabled={!!operation}
					onClick={() => run(refreshUsb)}
				>
					Find USB devices
				</Button>
				{devices.length > 0 && (
					<Select value={usbSerial} onValueChange={(v) => setSerial(v || "")}>
						<SelectTrigger aria-label="USB device">
							<SelectValue placeholder="Choose USB device">
								{usbSerial
									? devices
											.find((d) => d.serial === usbSerial)
											?.model.replaceAll("_", " ")
									: undefined}
							</SelectValue>
						</SelectTrigger>
						<SelectContent>
							{devices.map((d) => (
								<SelectItem
									key={d.serial}
									value={d.serial}
									disabled={!d.usb || d.state !== "device"}
								>
									{d.model.replaceAll("_", " ")} ·{" "}
									{d.state === "unauthorized"
										? "Allow this computer on your phone"
										: d.state === "device" && d.usb
											? "Ready"
											: d.state}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				)}
				<Button
					size="sm"
					disabled={!!operation || !usbSerial || !peerId}
					onClick={() =>
						operate("usb", () =>
							window.lyra.usb({ action: "connect", serial: usbSerial, peerId }),
						)
					}
				>
					{operation === "usb" ? "Connecting…" : "Connect with USB debugging"}
				</Button>
			</div>
			{devices.some((d) => d.usb && d.state === "unauthorized") && (
				<p className="settings-note" role="status">
					Unlock your phone and approve the USB debugging prompt, then find USB
					devices again.
				</p>
			)}
			{routes.map((r) => (
				<div key={r.peerId} className="actions" role="status">
					<span>USB connected · {name(r.peerId)}</span>
					<Button
						size="sm"
						variant="outline"
						disabled={!!operation}
						onClick={() =>
							operate("usb", () =>
								window.lyra.usb({ action: "disconnect", peerId: r.peerId }),
							)
						}
					>
						Disconnect USB
					</Button>
				</div>
			))}
			<details>
				<summary>Accessory USB · Experimental, no USB debugging</summary>
				<p className="settings-note">
					Use this if you want to connect without Developer options. It changes
					the phone's USB mode and may need OS USB permissions or a compatible
					Windows driver.
				</p>
				<ol className="settings-note text-muted-foreground list-decimal pl-5 text-sm">
					<li>
						Choose your paired phone above, then find and select its USB device
						below.
					</li>
					<li>
						Connect accessory USB and approve the Android prompt to open Lyra.
					</li>
					<li>
						If no prompt appears, open Lyra on the phone, go to Settings, and
						tap Connect accessory.
					</li>
				</ol>
				<div className="actions">
					<Button
						size="sm"
						variant="outline"
						disabled={!!operation}
						onClick={() => run(refreshAccessory)}
					>
						Find accessory candidates
					</Button>
					{accessories.length > 0 && (
						<Select
							value={accessoryId}
							onValueChange={(v) => setAccessoryId(v || "")}
						>
							<SelectTrigger aria-label="Accessory USB device">
								<SelectValue placeholder="Choose Android USB device">
									{accessoryId
										? `${accessories.find((d) => d.id === accessoryId)?.accessory ? "Lyra accessory" : accessories.find((d) => d.id === accessoryId)?.vendor === 0x18d1 ? "Google USB device" : "USB device"} · ${accessoryId}`
										: undefined}
								</SelectValue>
							</SelectTrigger>
							<SelectContent>
								{accessories.map((d) => (
									<SelectItem key={d.id} value={d.id}>
										{d.accessory
											? "Lyra accessory"
											: d.vendor === 0x18d1
												? "Google USB device"
												: "USB device"}{" "}
										· {d.id} · {d.vendor.toString(16)}:{d.product.toString(16)}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					)}
					<Button
						size="sm"
						variant="outline"
						disabled={!!operation || !accessoryId || !peerId}
						onClick={() =>
							operate("accessory", () =>
								window.lyra.usb({
									action: "accessoryConnect",
									peerId,
									id: accessoryId,
								}),
							)
						}
					>
						{operation === "accessory"
							? "Waiting for Android approval…"
							: "Connect accessory USB"}
					</Button>
				</div>
			</details>
			{accessory && (
				<div className="actions" role="status">
					<span>Accessory USB connected · {name(accessory.peerId)}</span>
					<Button
						size="sm"
						variant="outline"
						disabled={!!operation}
						onClick={() =>
							operate("accessory", () =>
								window.lyra.usb({ action: "accessoryDisconnect" }),
							)
						}
					>
						Disconnect accessory
					</Button>
				</div>
			)}
			<details>
				<summary>Advanced · Separate scrcpy viewer</summary>
				<p className="settings-note">
					Requires a separately installed scrcpy. Stop Lyra mirroring before
					opening it; simultaneous capture can stall the phone's hardware
					encoder.
				</p>
				<Button
					size="sm"
					variant="outline"
					disabled={!!operation || !usbSerial}
					onClick={() =>
						run(() => window.lyra.usb({ action: "mirror", serial: usbSerial }))
					}
				>
					Toggle scrcpy mirror
				</Button>
			</details>
			<p className="settings-note">
				USB carries phone-to-computer mirroring and original-media playback. To
				share this computer's screen with Android, use Wi-Fi or USB tethering.
			</p>
		</section>
	);
}
