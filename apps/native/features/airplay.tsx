import { useEffect, useState } from "react";
import { Modal, View, TextInput, Pressable } from "react-native";
import BottomSheet, { BottomSheetScrollView } from "@gorhom/bottom-sheet";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import Native from "../modules/lyra-engine";
import { Text } from "./text";
import { Button, useTheme } from "./ui";

type State = {
	state: string;
	error?: string;
	receivers?: { name: string; ip: string; port: number }[];
	capture?: { error?: string; active: boolean; stopped: boolean };
};
export function AirPlay() {
	const { s, colors } = useTheme();
	const [open, setOpen] = useState(false);
	const [manual, setManual] = useState(false);
	const [state, setState] = useState<State>({ state: "idle" });
	const [ip, setIp] = useState("");
	const [port, setPort] = useState("7000");
	const [code, setCode] = useState("");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const call = async (value: Record<string, unknown>) => {
		setError("");
		setBusy(true);
		try {
			if (value.cmd === "discover" || value.cmd === "connect") {
				const permission = await Native.requestPermissionsAsync();
				if (!permission.granted)
					throw new Error("Allow local network access to use AirPlay");
			}
			if (value.cmd === "discover")
				await Native.airplayAsync(JSON.stringify({ cmd: "stop-discovery" }));
			const result = await Native.airplayAsync(JSON.stringify(value));
			if (result) setState(JSON.parse(result));
			if (value.cmd === "connect") setOpen(false);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	};
	useEffect(() => {
		let live = true,
			timer: ReturnType<typeof setTimeout>;
		const poll = async () => {
			try {
				const next = JSON.parse(
					await Native.airplayAsync(JSON.stringify({ cmd: "status" })),
				);
				if (live) setState(next);
			} catch {}
			if (live) timer = setTimeout(poll, 1000);
		};
		void poll();
		return () => {
			live = false;
			clearTimeout(timer);
		};
	}, []);
	useEffect(() => {
		if (!open)
			void Native.airplayAsync(JSON.stringify({ cmd: "stop-discovery" })).catch(
				() => {},
			);
		return () => {
			void Native.airplayAsync(JSON.stringify({ cmd: "stop-discovery" })).catch(
				() => {},
			);
		};
	}, [open]);
	const waiting =
		state.state === "pin_required" || state.state === "password_required";
	return (
		<View style={{ gap: 10, paddingVertical: 16 }}>
			<Text style={s.h2}>AirPlay</Text>
			<Text style={s.small}>
				Share this phone's screen with a TV or a Lyra laptop receiver.
			</Text>
			<Button
				title="Choose AirPlay receiver"
				onPress={() => {
					setOpen(true);
					void call({ cmd: "discover" });
				}}
				disabled={busy || !["idle", "error"].includes(state.state)}
			/>
			{state.state !== "idle" && (
				<Text style={s.body}>
					{state.state === "sharing"
						? "Sharing your screen"
						: waiting
							? "Enter the receiver code below"
							: "Connecting…"}
				</Text>
			)}
			{waiting && (
				<>
					<TextInput
						accessibilityLabel={
							state.state === "password_required"
								? "AirPlay password"
								: "Code shown on receiver"
						}
						placeholder={
							state.state === "password_required"
								? "AirPlay password"
								: "Code shown on receiver"
						}
						placeholderTextColor={colors.secondary}
						secureTextEntry
						value={code}
						onChangeText={setCode}
						style={[
							s.body,
							{
								padding: 10,
								borderWidth: 1,
								borderColor: colors.line,
								borderRadius: 10,
								fontFamily: "DMSans_400Regular",
							},
						]}
					/>
					<Button
						title="Connect"
						onPress={() => {
							void call({ cmd: "credential", value: code });
							setCode("");
						}}
						disabled={!code || busy}
					/>
				</>
			)}
			{state.state !== "idle" && (
				<Button
					title="Stop AirPlay"
					onPress={() => void call({ cmd: "stop" })}
				/>
			)}
			{!!(error || state.error || state.capture?.error) && (
				<Text accessibilityRole="alert" style={s.small}>
					{error || state.error || state.capture?.error}
				</Text>
			)}
			<Modal
				visible={open}
				transparent
				animationType="fade"
				onRequestClose={() => setOpen(false)}
			>
				<GestureHandlerRootView style={{ flex: 1 }}>
					<BottomSheet
						index={0}
						snapPoints={["70%"]}
						enableDynamicSizing={false}
						enablePanDownToClose
						onClose={() => setOpen(false)}
						backgroundStyle={{ backgroundColor: colors.surface }}
						handleIndicatorStyle={{ backgroundColor: colors.secondary }}
					>
						<BottomSheetScrollView
							keyboardShouldPersistTaps="handled"
							contentContainerStyle={{ padding: 24, gap: 14 }}
						>
							<Text style={s.h2}>AirPlay receiver</Text>
							{state.receivers?.map((r) => (
								<Pressable
									key={`${r.ip}:${r.port}`}
									accessibilityRole="button"
									accessibilityLabel={`Share screen to ${r.name}`}
									disabled={busy}
									onPress={() =>
										void call({ cmd: "connect", ip: r.ip, port: r.port })
									}
									style={{ paddingVertical: 10 }}
								>
									<Text style={s.body}>{r.name}</Text>
									<Text style={s.small}>Tap to share your screen</Text>
								</Pressable>
							))}
							{!state.receivers?.length && (
								<Text style={s.small}>
									Looking for AirPlay receivers on this Wi-Fi. Enable AirPlay on
									your TV or Receive AirPlay on your laptop. Devices will appear
									here by name.
								</Text>
							)}
							<Button
								title="Search again"
								disabled={busy}
								onPress={() => void call({ cmd: "discover" })}
							/>
							<Button
								title={
									manual ? "Hide advanced connection" : "Advanced connection"
								}
								onPress={() => setManual(!manual)}
							/>
							{manual && (
								<>
									<TextInput
										accessibilityLabel="AirPlay receiver IP address"
										placeholder="Receiver IP address"
										placeholderTextColor={colors.secondary}
										autoCapitalize="none"
										autoCorrect={false}
										value={ip}
										onChangeText={setIp}
										style={[
											s.body,
											{ padding: 10, fontFamily: "DMSans_400Regular" },
										]}
									/>
									<TextInput
										accessibilityLabel="AirPlay receiver port"
										placeholder="7000"
										placeholderTextColor={colors.secondary}
										keyboardType="number-pad"
										value={port}
										onChangeText={setPort}
										style={[
											s.body,
											{ padding: 10, fontFamily: "DMSans_400Regular" },
										]}
									/>
									<Button
										title="Share screen"
										primary
										disabled={busy || !ip}
										onPress={() =>
											void call({ cmd: "connect", ip, port: Number(port) })
										}
									/>
								</>
							)}
							{!!(error || state.error) && (
								<Text style={s.small}>{error || state.error}</Text>
							)}
							<Button title="Close" onPress={() => setOpen(false)} />
						</BottomSheetScrollView>
					</BottomSheet>
				</GestureHandlerRootView>
			</Modal>
		</View>
	);
}
