import BottomSheet, {
	BottomSheetBackdrop,
	BottomSheetScrollView,
} from "@gorhom/bottom-sheet";
import type { ScreenConnection } from "@lyra-v2/protocol/screen";
import { useState } from "react";
import { Modal, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import Native from "../modules/lyra-engine";
import { useLyra } from "./lyra";
import { Text } from "./text";
import { Button, useTheme } from "./ui";

export function ScreenConnectionDrawer({
	peerId,
	mode,
	close,
}: {
	peerId: string;
	mode: "share" | "view";
	close: () => void;
}) {
	const { snapshot, media, run } = useLyra();
	const { s, colors } = useTheme();
	const peer = snapshot?.peers.find((p) => p.device.id === peerId);
	const usbReady = snapshot?.usbPeers?.includes(peerId) === true;
	const supportsUsb = mode === "share" && peer?.device.platform !== "android";
	const [connection, setConnection] = useState<ScreenConnection>(
		supportsUsb && usbReady ? "usb" : "network",
	);
	const [error, setError] = useState("");
	const [connecting, setConnecting] = useState(false);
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
		<Modal visible transparent animationType="fade" onRequestClose={close}>
			<GestureHandlerRootView style={{ flex: 1 }}>
				<BottomSheet
					index={0}
					snapPoints={["75%"]}
					enableDynamicSizing={false}
					enablePanDownToClose
					onClose={close}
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
								primary={connection === "network"}
								onPress={() => setConnection("network")}
							/>
							<Button
								title="USB cable"
								primary={connection === "usb"}
								disabled={!supportsUsb}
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
										: "Connect the USB cable. On the computer, choose View screen, then USB cable, and connect your phone there."}
								</Text>
								{!usbReady && (
									<>
										<Text style={s.small}>
											Approve Android's accessory prompt. If it did not appear,
											tap Connect accessory below. USB debugging can also be set
											up from the computer.
										</Text>
										<Button
											title={
												connecting
													? "Waiting for USB approval…"
													: "Connect accessory"
											}
											disabled={connecting}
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
						{!!error && (
							<Text accessibilityRole="alert" style={s.body}>
								{error}
							</Text>
						)}
						<Button
							title={`${mode === "share" ? "Share" : "View"} via ${connection === "usb" ? "USB" : "Wi-Fi / network"}`}
							primary
							disabled={
								connection === "usb" ? !supportsUsb || !usbReady : !peer?.online
							}
							onPress={() => {
								close();
								run(async () => {
									const controller = media.current;
									if (!controller)
										throw Error("Enable Lyra before sharing screens");
									await (mode === "share"
										? controller.share(peerId, connection)
										: controller.view(peerId, connection));
								});
							}}
						/>
						<Button title="Cancel" onPress={close} />
					</BottomSheetScrollView>
				</BottomSheet>
			</GestureHandlerRootView>
		</Modal>
	);
}
