import {Text} from "./text";
import React, { memo, useRef, useState } from "react";
import { Modal, View,  Pressable, StyleSheet } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CameraView, useCameraPermissions } from "expo-camera";
import Svg, { Rect, G } from "react-native-svg";
import { pairingQr } from "@lyra-v2/protocol/qr";
import { useLyra } from "./lyra";
import { Button, Symbol, useTheme } from "./ui";
export const PairingQr = memo(function PairingQr({ value }: { value: string }) {
	const q = pairingQr(value);
	return (
		<View style={local.qr}>
			<Svg
				width="100%"
				height="100%"
				viewBox={`0 0 ${q.size} ${q.size}`}
				accessibilityLabel="Pairing QR code"
			>
				<Rect width={q.size} height={q.size} rx={9} fill="#fafafa" />
				{q.dots.map((p) => (
					<Rect
						key={`${p.x}-${p.y}`}
						x={p.x + 0.06}
						y={p.y + 0.06}
						width={0.88}
						height={0.88}
						rx={0.36}
						fill="#171717"
					/>
				))}
				{q.finders.map((p) => (
					<G key={`${p.x}-${p.y}`}>
						<Rect x={p.x} y={p.y} width={7} height={7} rx={2} fill="#171717" />
						<Rect
							x={p.x + 1}
							y={p.y + 1}
							width={5}
							height={5}
							rx={1.3}
							fill="#fafafa"
						/>
						<Rect
							x={p.x + 2}
							y={p.y + 2}
							width={3}
							height={3}
							rx={0.8}
							fill="#171717"
						/>
					</G>
				))}
			</Svg>
		</View>
	);
});
export function MyCode({
	visible,
	onClose,
}: {
	visible: boolean;
	onClose: () => void;
}) {
	const { s, colors } = useTheme();

	const { snapshot } = useLyra();
	const insets = useSafeAreaInsets();
	return (
		<Modal visible={visible} animationType="slide" onRequestClose={onClose}>
			<View style={[s.modal, { paddingTop: insets.top + 20 }]}>
				<View style={s.modalHeader}>
					<Text style={s.h2}>Your pairing code</Text>
					<Button title="Done" onPress={onClose} />
				</View>
				<View
					style={{
						flex: 1,
						alignItems: "center",
						justifyContent: "center",
						gap: 20,
					}}
				>
					{snapshot?.invite && <PairingQr value={snapshot.invite} />}
					<Text style={s.h2}>{snapshot?.device.name}</Text>
					<Text style={[s.body, { textAlign: "center", maxWidth: 280 }]}>
						Scan this code on your other device to pair automatically.
					</Text>
				</View>
			</View>
		</Modal>
	);
}
export function Scanner({
	visible,
	onClose,
}: {
	visible: boolean;
	onClose: () => void;
}) {
	const { s, colors } = useTheme();

	const { run, connect } = useLyra();
	const locked = useRef(false);
	const insets = useSafeAreaInsets();
	return (
		<Modal
			visible={visible}
			animationType="slide"
			onShow={() => {
				locked.current = false;
			}}
			onRequestClose={onClose}
		>
			<View style={{ flex: 1, backgroundColor: "#000" }}>
				{visible && (
					<CameraView
						style={StyleSheet.absoluteFill}
						barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
						onBarcodeScanned={(result) => {
							if (locked.current || !result.data.startsWith("lyra://pair/"))
								return;
							locked.current = true;
							run(() => connect(result.data));
							onClose();
						}}
					/>
				)}
				<View
					style={{
						padding: 24,
						paddingTop: insets.top + 20,
						flexDirection: "row",
						alignItems: "center",
						justifyContent: "space-between",
					}}
				>
					<Text style={s.h2}>Scan a pairing code</Text>
					<Button title="Close scanner" onPress={onClose} />
				</View>
				<View
					pointerEvents="none"
					style={{ flex: 1, alignItems: "center", justifyContent: "center" }}
				>
					<View style={local.scanFrame} />
					<Text
						style={[
							s.body,
							{
								color: "#ddd",
								marginTop: 28,
								textAlign: "center",
								maxWidth: 280,
							},
						]}
					>
						Open Add device in Lyra on your computer.
					</Text>
				</View>
				<View style={{ height: 100 }} />
			</View>
		</Modal>
	);
}
export function useScanner() {
	const { running, start, run } = useLyra();
	const [scan, setScan] = useState(false);
	const [permission, request] = useCameraPermissions();
	const open = () =>
		run(async () => {
			if (!running) await start();
			const p = permission?.granted ? permission : await request();
			if (!p.granted)
				throw new Error("Allow camera access to scan pairing codes");
			setScan(true);
		});
	return { scan, open, close: () => setScan(false) };
}
export function PairApprovals() {
	const { s, colors } = useTheme();

	const { snapshot, command, run, invite, setInvite, connect } = useLyra();
	const insets = useSafeAreaInsets();
	return (
		<>
			{snapshot?.pairings
				.filter((p) => p.outbound)
				.map((p) => (
					<View
						key={p.id}
						style={{
							borderColor: colors.line,
							borderTopWidth: 1,
							borderBottomWidth: 1,
							paddingVertical: 24,
							marginBottom: 24,
						}}
					>
						<Text style={s.h2}>
							{p.outbound
								? p.approved ? "Pairing…" : "Waiting for approval"
								: `Pair with ${p.device.name}?`}
						</Text>
						<Text style={[s.body, { marginTop: 8 }]}>
							{p.approved ? "Connecting to your device…" : "Compare this code on both devices."}
						</Text>
						{!p.approved && <Text style={s.verification}>{p.code}</Text>}
						<View style={s.actions}>
							{!p.outbound && (
								<Button
									title="Codes match · Pair"
									primary
									onPress={() =>
										run(() => command({ action: "approvePair", id: p.id }))
									}
								/>
							)}
							<Button
								title="Cancel"
								onPress={() =>
									run(() => command({ action: "rejectPair", id: p.id }))
								}
							/>
						</View>
					</View>
				))}
			<Modal
				visible={!!invite}
				animationType="slide"
				transparent
				onRequestClose={() => setInvite("")}
			>
				<View style={local.backdrop}>
					<View
						style={[
							local.confirm,
							{ backgroundColor: colors.surface },
							{ paddingBottom: insets.bottom + 28 },
						]}
					>
						<View style={s.modalHeader}>
							<Text style={s.h2}>Connect this device?</Text>
							<Pressable
								accessibilityLabel="Close pairing"
								onPress={() => setInvite("")}
							>
								<Symbol name="x" />
							</Pressable>
						</View>
						<Text style={[s.body, { marginBottom: 24 }]}>
							A verification code will appear on both devices. Approve only when
							the codes match.
						</Text>
						<Button
							title="Connect"
							primary
							onPress={() => run(() => connect(invite))}
						/>
					</View>
				</View>
			</Modal>
		</>
	);
}
const local = StyleSheet.create({
	qr: {
		width: 310,
		height: 310,
		maxWidth: "100%",
		padding: 14,
		backgroundColor: "#fafafa",
		borderRadius: 24,
	},
	scanFrame: {
		width: 260,
		height: 260,
		borderWidth: 2,
		borderColor: "#fff",
		borderRadius: 36,
		backgroundColor: "#ffffff08",
	},
	backdrop: { flex: 1, backgroundColor: "#000b", justifyContent: "flex-end" },
	confirm: {
		backgroundColor: "#161616",
		padding: 28,
		borderTopLeftRadius: 28,
		borderTopRightRadius: 28,
	},
});
