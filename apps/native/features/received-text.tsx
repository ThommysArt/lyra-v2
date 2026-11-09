import { useEffect, useState } from "react";
import { Modal, View, ScrollView } from "react-native";
import * as Clipboard from "expo-clipboard";
import { SafeAreaView } from "react-native-safe-area-context";
import Native from "../modules/lyra-engine";
import { Text } from "./text";
import { Button, useTheme } from "./ui";
export function ReceivedText({ id, close }: { id: string; close: () => void }) {
	const { s, colors } = useTheme();
	const [text, setText] = useState(""),
		[error, setError] = useState("");
	useEffect(() => {
		setText("");
		setError("");
		let live = true;
		if (id)
			void Native.readTextAsync(id)
				.then((v) => {
					if (live) setText(v);
				})
				.catch((e) => {
					if (live) setError(String(e.message || e));
				});
		return () => {
			live = false;
		};
	}, [id]);
	return (
		<Modal visible={!!id} animationType="slide" onRequestClose={close}>
			<SafeAreaView style={s.modal}>
				<View style={s.modalHeader}>
					<Text style={s.h2}>Received text</Text>
					<Button title="Close" onPress={close} />
				</View>
				<ScrollView>
					<Text
						selectable
						style={{ color: colors.fg, fontSize: 16, lineHeight: 24 }}
					>
						{error || text}
					</Text>
				</ScrollView>
				<Button
					title="Copy"
					disabled={!text}
					onPress={() =>
						void Clipboard.setStringAsync(text).catch((e) =>
							setError(String(e)),
						)
					}
				/>
			</SafeAreaView>
		</Modal>
	);
}
