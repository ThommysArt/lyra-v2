import {Text} from "./text";
import { Modal, View, } from "react-native";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLyra } from "./lyra";
import { Button, useTheme } from "./ui";
/** Consent lives above navigation so incoming requests also work in Settings or Transfers. */
export function ConnectionPrompts() {
	const { s, colors } = useTheme();

	const { snapshot, screen, media, run, command, busy } = useLyra();
	const router = useRouter();
	const insets = useSafeAreaInsets();
	const pair = snapshot?.pairings.find((p) => !p.outbound && !p.approved);
	const incoming = screen.status === "incoming";
	const name =
		snapshot?.peers.find((p) => p.device.id === screen.peerId)?.device.name ||
		"Your device";
	const decline = () =>
		run(() =>
			incoming
				? media.current!.reject()
				: command({ action: "rejectPair", id: pair!.id }),
		);
	return (
		<Modal
			visible={incoming || !!pair}
			transparent
			animationType="fade"
			onRequestClose={decline}
		>
			<View
				style={{
					flex: 1,
					backgroundColor: "#000b",
					justifyContent: "flex-end",
				}}
			>
				<View
					style={{
						backgroundColor: colors.surface,
						borderTopLeftRadius: 26,
						borderTopRightRadius: 26,
						padding: 28,
						paddingBottom: Math.max(insets.bottom, 16) + 20,
					}}
				>
					<Text style={[s.h2, { fontSize: 22 }]}>
						{incoming
							? screen.request === "view"
								? `${name} wants to view your screen${screen.connection === "usb" ? " via USB" : screen.connection === "network" ? " via Wi-Fi / network" : ""}`
								: `View ${name}’s screen?`
							: `Pair with ${pair?.device.name}?`}
					</Text>
					{!incoming && (
						<>
							<Text style={[s.body, { marginTop: 12 }]}>
								Compare this code on both devices.
							</Text>
							<Text style={s.verification}>{pair?.code}</Text>
						</>
					)}
					<View style={[s.actions, { marginTop: 24 }]}>
						<Button
							title={incoming ? "Allow" : "Codes match · Pair"}
							disabled={busy}
							primary
							onPress={() =>
								run(async () => {
									router.navigate("/");
									if (incoming) await media.current!.accept();
									else await command({ action: "approvePair", id: pair!.id });
								})
							}
						/>
						<Button title={incoming ? "Decline" : "Cancel"} onPress={decline} />
					</View>
				</View>
			</View>
		</Modal>
	);
}
