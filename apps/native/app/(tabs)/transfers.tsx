import { Text } from "../../features/text";
import { ReceivedText } from "../../features/received-text";
import { useCallback, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";
import { View, Linking, AppState } from "react-native";
import type { ErrorBoundaryProps } from "expo-router";
import Progress from "../../features/progress";
import {
	bytes,
	transferChannels,
	transferSpeed,
	type Transfer,
	type TransferHistory,
} from "@lyra-v2/protocol";
import { useLyra } from "../../features/lyra";
import { Page, Button, Symbol, useTheme } from "../../features/ui";
export function ErrorBoundary({ retry }: ErrorBoundaryProps) {
	const { s, colors } = useTheme();

	return (
		<Page title="Transfers">
			<Text style={s.body}>Transfers could not be displayed.</Text>
			<Button
				title="Try again"
				onPress={() => void retry()}
				style={{ alignSelf: "flex-start", marginTop: 20 }}
			/>
		</Page>
	);
}
export default function Transfers() {
	const { s, colors } = useTheme();

	const [textId, setTextId] = useState("");
	const { running, run, command, sendFiles } = useLyra();
	const [history, setHistory] = useState<TransferHistory>();
	const [limit, setLimit] = useState(60);
	const cursor = useRef<
		| (Pick<TransferHistory, "instance" | "revision"> & { limit: number })
		| undefined
	>(undefined);
	const transfers = history?.transfers ?? [];
	useFocusEffect(
		useCallback(() => {
			if (!running) return;
			let live = true;
			let pending = false;
			let timer: ReturnType<typeof setTimeout>;
			const refresh = async () => {
				if (!live || pending || AppState.currentState === "background") return;
				pending = true;
				try {
					const previous = cursor.current;
					const next: TransferHistory | null = await command({
						action: "transferHistory",
						limit,
						instance: previous?.instance,
						revision: previous?.limit === limit ? previous.revision : undefined,
					});
					if (live && next) {
						cursor.current = {
							instance: next.instance,
							revision: next.revision,
							limit,
						};
						setHistory(next);
					}
				} catch {
					// The provider reports when the connection service stops.
				} finally {
					pending = false;
					if (live) timer = setTimeout(refresh, 500);
				}
			};
			const appState = AppState.addEventListener("change", (status) => {
				clearTimeout(timer);
				if (status === "active") void refresh();
			});
			void refresh();
			return () => {
				live = false;
				clearTimeout(timer);
				appState.remove();
			};
		}, [command, limit, running]),
	);
	const renderTransfer = ({ item: t }: { item: Transfer }) => (
		<View
			key={t.id}
			style={{
				borderBottomWidth: 1,
				borderColor: "#282828",
				paddingVertical: 16,
				gap: 12,
			}}
		>
			<View style={{ flexDirection: "row", gap: 16 }}>
				<Symbol
					name={t.direction === "send" ? "arrow-up-right" : "arrow-down-left"}
					color="#888"
				/>
				<View style={{ flex: 1, gap: 7 }}>
					<Text style={[s.h2, { fontSize: 16 }]}>{t.name}</Text>
					<Text style={s.small}>
						{bytes(t.offset)} / {bytes(t.size)}
						{t.channel && ` · ${transferChannels[t.channel]}`}
						{transferSpeed(t) ? ` · ${transferSpeed(t)}` : ""} ·{" "}
						{t.state === "waiting" ? "Waiting for device" : t.state === "finalizing" ? "Saving to Downloads" : t.state}
					</Text>
				</View>
			</View>
			{!["complete", "cancelled"].includes(t.state) && (
				<Progress value={Math.max(0, Math.min(1, t.offset / (t.size || 1)))} />
			)}
			{t.error && (
				<Text style={[s.small, { color: colors.error, paddingLeft: 37 }]}>
					{t.error}
				</Text>
			)}
			<View style={[s.actions, { paddingLeft: 37 }]}>
				{t.state === "offered" && (
					<Button
						title="Accept"
						primary
						onPress={() =>
							run(() => command({ action: "acceptTransfer", id: t.id }))
						}
					/>
				)}
				{t.state==="waiting" && <Button title="Retry now" onPress={()=>run(()=>command({action:"retryNow"}))}/>}
                {t.direction === "send" && t.state === "paused" && (
					<Button
						title="Resume"
						onPress={() => run(() => command({ action: "resume", id: t.id }))}
					/>
				)}
				{!["complete", "cancelled"].includes(t.state) && (
					<Button
						title="Cancel"
						onPress={() => run(() => command({ action: "cancel", id: t.id }))}
					/>
				)}
				{t.direction === "receive" &&
					t.state === "complete" &&
					t.destination?.startsWith("content:") && (
						<Button
							title={t.kind === "text" ? "View text" : "Open file"}
							onPress={() =>
								t.kind === "text"
									? setTextId(t.id)
									: run(() => Linking.openURL(t.destination!))
							}
						/>
					)}
			</View>
		</View>
	);
	return (
		<View style={{ flex: 1 }}>
			<Page
				title="Transfers"
				action={
					<Button title="New transfer" onPress={() => run(() => sendFiles())} />
				}
				list={{
					data: transfers,
					renderItem: renderTransfer,
					keyExtractor: (transfer) => transfer.id,
					onEndReached: () => {
						if (history && transfers.length < history.total)
							setLimit((loaded) => Math.max(loaded, transfers.length + 60));
					},
					ListEmptyComponent:
						!running || history ? (
							<View style={s.empty}>
								<Symbol name="repeat" size={36} color="#777" />
								<Text style={s.h2}>No transfers yet</Text>
							</View>
						) : null,
				}}
			/>
			<ReceivedText id={textId} close={() => setTextId("")} />
		</View>
	);
}
