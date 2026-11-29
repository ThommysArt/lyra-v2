import BottomSheet, {
	BottomSheetBackdrop,
	BottomSheetScrollView,
} from "@gorhom/bottom-sheet";
import type { ScreenConnection } from "@lyra-v2/protocol/screen";
import { useEffect, useRef, useState } from "react";
import { Modal, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import Native from "../modules/lyra-engine";
import { useLyra } from "./lyra";
import { Text } from "./text";
import { Button, Switch, useTheme } from "./ui";

export function ScreenConnectionDrawer({
	peerId,
	mode,
	close,
}: {
	peerId: string;
	mode: "share" | "view";
	close: () => void;
}) {
	const { snapshot, media, command } = useLyra();
	const { s, colors } = useTheme();
	const peer = snapshot?.peers.find((p) => p.device.id === peerId);
	const usbReady = snapshot?.usbPeers?.includes(peerId) === true;
	const supportsUsb = mode === "share" && peer?.device.platform !== "android";
	const [connection, setConnection] = useState<ScreenConnection>(
		supportsUsb && usbReady ? "usb" : "network",
	);
	const [error, setError] = useState("");
	const [connecting, setConnecting] = useState(false);
	const [starting, setStarting] = useState(false);
	const [audio, setAudio] = useState(true);
	useEffect(() => {
		void Native.screenOptionsAsync("{}")
			.then((value) => setAudio(JSON.parse(value).audio))
			.catch((e) => setError(String(e)));
	}, []);
	const cancelled = useRef(false);
	useEffect(() => {
		cancelled.current = false;
		return () => {
			cancelled.current = true;
		};
	}, []);
	const dismiss = () => {
		cancelled.current = true;
		close();
	};
	const begin = async () => {
		if (starting) return;
		setStarting(true);
		setError("");
		try {
			if (connection === "usb") {
				const deadline = Date.now() + 30000;
				while (
					!(await command({ action: "snapshot" })).usbPeers?.includes(peerId)
				) {
					if (cancelled.current) return;
					if (Date.now() >= deadline)
						throw Error(
							"USB is not ready. Keep Lyra open on the computer, enable USB debugging on your phone and approve this computer, then try again. Accessory mode must be connected from the computer first.",
						);
					await new Promise((resolve) => setTimeout(resolve, 500));
				}
			}
			if (cancelled.current) return;
			const controller = media.current;
			if (!controller) throw Error("Enable Lyra before sharing screens");
			await (mode === "share"
				? controller.share(peerId, connection)
				: controller.view(peerId, connection));
			close();
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setStarting(false);
		}
	};
	const connectUsb = async () => {
		setConnecting(true);
		setError("");
		try {
			const state = JSON.parse(await Native.usbAccessoryAsync(true));
			if (state.error) throw Error(state.error);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setConnecting(false);
		}
	};
	return (
		<Modal visible transparent animationType="fade" onRequestClose={dismiss}>
			<GestureHandlerRootView style={{ flex: 1 }}>
				<BottomSheet
					index={0}
					snapPoints={["75%"]}
					enableDynamicSizing={false}
					enablePanDownToClose
					onClose={dismiss}
					backgroundStyle={{
						backgroundColor: colors.surface,
						borderRadius: 28,
					}}
					handleIndicatorStyle={{ backgroundColor: colors.secondary }}
					backdropComponent={(props) => (
						<BottomSheetBackdrop
							{...props}
							appearsOnIndex={0}
							disappearsOnIndex={-1}
						/>
					)}
				>
					<BottomSheetScrollView
						contentContainerStyle={{ padding: 24, gap: 18, paddingBottom: 48 }}
					>
						<Text style={s.h2}>
							{mode === "share"
								? `Share screen with ${peer?.device.name}`
								: `View ${peer?.device.name}'s screen`}
						</Text>
						<Text style={s.body}>Choose how to carry the screen video.</Text>
						<View style={s.actions}>
							<Button
								title="Wi-Fi / network"
								disabled={starting}
								primary={connection === "network"}
								onPress={() => setConnection("network")}
							/>
							<Button
								title="USB cable"
								primary={connection === "usb"}
								disabled={starting || !supportsUsb}
								onPress={() => setConnection("usb")}
							/>
						</View>
						{!supportsUsb && (
							<Text style={s.small}>
								USB currently mirrors this phone to a computer. Viewing the
								computer's screen uses Wi-Fi / network.
							</Text>
						)}
						{connection === "usb" && (
							<>
								<Text style={s.body}>
									{usbReady
										? "USB connected to this computer. Video will use the cable."
										: "Connect the cable and keep Lyra open on the computer. With USB debugging enabled and this computer authorized, tap Share via USB to connect and start."}
								</Text>
								{!usbReady && (
									<>
										<Text style={s.small}>
											Using experimental accessory mode instead? Complete its
											setup on the computer, then approve Android's prompt.
										</Text>
										<Button
											title={
												connecting
													? "Waiting for USB approval…"
													: "Connect accessory"
											}
											disabled={starting || connecting}
											onPress={() => void connectUsb()}
										/>
									</>
								)}
								<Text style={s.small}>
									USB video will not switch to Wi-Fi if the cable is
									unavailable.
								</Text>
							</>
						)}
						<View style={s.row}>
							<Text style={s.body}>Include permitted app audio</Text>
							<Switch
								label="Include permitted app audio"
								value={audio}
								onValueChange={(enabled) => {
									void Native.screenOptionsAsync(
										JSON.stringify({ audio: enabled }),
									)
										.then(() => setAudio(enabled))
										.catch((e) => setError(String(e)));
								}}
							/>
						</View>
						<Text style={s.small}>
							Android only shares audio from apps that allow playback capture.
						</Text>
						{!!error && (
							<Text accessibilityRole="alert" style={s.body}>
								{error}
							</Text>
						)}
						<Button
							title={
								starting
									? connection === "usb"
										? "Connecting USB…"
										: "Connecting…"
									: `${mode === "share" ? "Share" : "View"} via ${connection === "usb" ? "USB" : "Wi-Fi / network"}`
							}
							primary
							disabled={
								starting ||
								connecting ||
								(connection === "usb" ? !supportsUsb : !peer?.online)
							}
							onPress={() => void begin()}
						/>
						<Button title="Cancel" onPress={dismiss} />
					</BottomSheetScrollView>
				</BottomSheet>
			</GestureHandlerRootView>
		</Modal>
	);
}
