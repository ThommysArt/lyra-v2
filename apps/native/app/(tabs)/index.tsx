import { ScreenConnectionDrawer } from "../../features/screen-connection";
import { PlaybackPanel } from "../../features/playback";
import {AirPlay} from "../../features/airplay";
import {Text} from "../../features/text";
import { useState, useEffect } from "react";
import { View,  Pressable } from "react-native";
import { useRouter } from "expo-router";
import { useLyra } from "../../features/lyra";
import { Page, Button, Symbol, useTheme } from "../../features/ui";
import {
	PairApprovals,
	Scanner,
	MyCode,
	useScanner,
} from "../../features/pairing";
import { ScreenPlayer } from "../../features/player";
export default function Devices() {
	const { s, colors } = useTheme();

	const {
		snapshot,
 screen,
		running,
		start,
		run,
		selected,
		setSelected,
		media,
		connect,
		sendFiles,
	} = useLyra();
	const [screenSetup, setScreenSetup] = useState<{peerId: string; mode: "share" | "view"} | null>(null);
 useEffect(() => { if (screen.status === "incoming") setScreenSetup(null); }, [screen.status]);
 const scanner = useScanner();
	const [myCode, setMyCode] = useState(false);
	const peers = snapshot?.peers ?? [];
	const router = useRouter();
	return (
		<Page
			title="Devices"
			action={
				<Pressable
					accessibilityRole="button"
					accessibilityLabel="Scan pairing code"
					onPress={scanner.open}
					style={{ padding: 10 }}
				>
					<Symbol name="maximize" />
				</Pressable>
			}
		>
			<PairApprovals />
 {screenSetup && <ScreenConnectionDrawer peerId={screenSetup.peerId} mode={screenSetup.mode} close={() => setScreenSetup(null)}/>}
			<ScreenPlayer />
            <PlaybackPanel/>
            <AirPlay />
			{!running && (
				<View style={{ gap: 14, paddingBottom: 26 }}>
					<Text style={s.body}>
						Enable connections to send files and share screens.
					</Text>
					<Button
						title="Enable Lyra"
						primary
						icon="power"
						onPress={() => run(start)}
					/>
				</View>
			)}
			{!peers.length ? (
				<View style={[s.empty, { paddingVertical: 50 }]}>
					<Symbol name="smartphone" size={42} color="#777" />
					<Text style={[s.h2, { fontSize: 24 }]}>Add your computer</Text>
					<Text style={[s.body, { textAlign: "center", maxWidth: 270 }]}>
						Scan its pairing code to connect.
					</Text>
					<Button
						title="Scan QR code"
						primary
						icon="maximize"
						style={{ marginTop: 12, alignSelf: "stretch" }}
						onPress={scanner.open}
					/>
					<Pressable
						accessibilityRole="button"
						onPress={() =>
							run(async () => {
								if (!running) await start();
								setMyCode(true);
							})
						}
						style={{ padding: 14 }}
					>
						<Text style={s.small}>Show my code instead</Text>
					</Pressable>
				</View>
			) : (
				<>
					<Text style={s.label}>YOUR DEVICES</Text>
					{peers.map((p) => (
						<View
							key={p.device.id}
							style={{
								borderBottomWidth: 1,
								borderColor: colors.line,
								paddingVertical: 20,
								gap: 18,
							}}
						>
							<Pressable
								accessibilityRole="button"
								accessibilityLabel={`Select ${p.device.name}`}
								onPress={() => setSelected(p.device.id)}
								style={{ flexDirection: "row", alignItems: "center", gap: 18 }}
							>
								<Symbol
									name={
										p.device.platform === "android" ? "smartphone" : "monitor"
									}
									size={27}
									color={
										selected === p.device.id ? colors.fg : colors.secondary
									}
								/>
								<View style={{ flex: 1 }}>
									<Text style={s.h2}>{p.device.name}</Text>
									<Text style={[s.small, { marginTop: 5 }]}>
										{p.online ? "Connected" : "Offline"}
									</Text>
								</View>
								<Symbol
									name={selected === p.device.id ? "check-circle" : "circle"}
									size={20}
									color={
										selected === p.device.id ? colors.fg : colors.secondary
									}
								/>
							</Pressable>
							<View style={s.actions}>
								<Button
									title="Share screen"
									onPress={() => setScreenSetup({peerId:p.device.id, mode:"share"})}
								/>
								<Button
									title="View screen"
									onPress={() => setScreenSetup({peerId:p.device.id, mode:"view"})}
								/>
							</View>
						</View>
					))}
					<Button
						title="Send files"
						primary
						icon="arrow-up-right"
						disabled={!selected || !running}
						style={{ marginTop: 28 }}
						onPress={() =>
							run(async () => {
								await sendFiles();
								router.push("/transfers");
							})
						}
					/>
					<Button
						title="Scan another device"
						icon="maximize"
						style={{ marginTop: 12 }}
						onPress={scanner.open}
					/>
				</>
			)}
			{(snapshot?.nearby ?? []).filter(
				(d) => !peers.some((p) => p.device.id === d.id),
			).length > 0 && (
				<>
					<Text style={s.label}>NEARBY</Text>
					{snapshot?.nearby
						.filter((d) => !peers.some((p) => p.device.id === d.id))
						.map((d) => (
							<View style={s.row} key={d.id}>
								<Text style={s.body}>{d.name}</Text>
								<Button title="Pair" onPress={() => run(() => connect(d))} />
							</View>
						))}
				</>
			)}
			<Scanner visible={scanner.scan} onClose={scanner.close} />
			<MyCode visible={myCode} onClose={() => setMyCode(false)} />
		</Page>
	);
}
