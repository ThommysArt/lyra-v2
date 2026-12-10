import {
	bytes,
	type RemoteFile,
	type RemoteFilePage,
	type TransferChannel,
	transferChannels,
} from "@lyra-v2/protocol";
import BottomSheet, {
	BottomSheetBackdrop,
	BottomSheetScrollView,
} from "@gorhom/bottom-sheet";
import { useFocusEffect } from "expo-router";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { ActivityIndicator, Modal, Pressable, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLyra } from "../../features/lyra";
import { Text } from "../../features/text";
import { tabBarController } from "../../features/tab-controller";
import { Button, Page, Symbol, useTheme } from "../../features/ui";
import Native from "../../modules/lyra-engine";

type Channel = TransferChannel | "auto";
type Selection = { peerId: string; channel: Channel };
const choices = { auto: "Automatic", ...transferChannels };

export default function Files() {
	const { snapshot, running, start, run } = useLyra();
	const { s, colors } = useTheme();
	const [target, setTarget] = useState<Selection>();
	const [channel, setChannel] = useState<Channel>("auto");
	const [choosing, setChoosing] = useState(false);
	const [file, setFile] = useState<RemoteFile>();
	const [path, setPath] = useState<string[]>([]);
	const [listing, setListing] = useState<RemoteFilePage>();
	const [pending, setPending] = useState("");
	const [status, setStatus] = useState("");
	const [error, setError] = useState("");
	const requestId = useRef(0);
	const peers =
		snapshot?.peers.filter(
			({ confirmed, device }) => confirmed && device.platform !== "android",
		) ?? [];
	const peer = peers.find(({ device }) => device.id === target?.peerId);
	useEffect(() => {
		tabBarController.scrollToTop("files", false);
	}, [path]);

	useFocusEffect(
		useCallback(
			() => () => {
				requestId.current++;
				setTarget(undefined);
				setChannel("auto");
				setChoosing(false);
				setFile(undefined);
				setPath([]);
				setListing(undefined);
				setPending("");
				setStatus("");
				setError("");
			},
			[],
		),
	);

	async function perform(
		label: string,
		work: (current: () => boolean) => Promise<void>,
	) {
		const id = ++requestId.current;
		const current = () => requestId.current === id;
		setPending(label);
		setStatus("");
		setError("");
		try {
			await work(current);
		} catch (failure) {
			if (current())
				setError(
					(failure instanceof Error
						? failure.message
						: String(failure)
					).replace(
						/^.*?\bCaused by: java\.lang\.(?:IllegalStateException|IllegalArgumentException):\s*/s,
						"",
					),
				);
		} finally {
			if (current()) setPending("");
		}
	}

	function browse(
		destination: Selection,
		nextPath: string[],
		after?: string,
		grant?: string,
	) {
		void perform("Opening folder…", async (current) => {
			const page: RemoteFilePage = JSON.parse(
				await Native.listRemoteFilesAsync(
					JSON.stringify({ ...destination, path: nextPath, after, grant }),
				),
			);
			if (!current()) return;
			setPath(nextPath);
			setListing(
				after && listing
					? { ...page, entries: [...listing.entries, ...page.entries] }
					: page,
			);
		});
	}

	function choose(peerId: string) {
		const destination = { peerId, channel };
		setChoosing(false);
		setTarget(destination);
		setPath([]);
		setListing(undefined);
		browse(destination, []);
	}

	function fetch(selected: RemoteFile, copy: boolean) {
		if (!target || !listing) return;
		setFile(undefined);
		void perform(copy ? "Copying image…" : "Downloading…", async (current) => {
			const used = await Native.fetchRemoteFileAsync(
				JSON.stringify({
					...target,
					path: [...path, selected.name],
					grant: listing.grant,
				}),
				copy,
			);
			if (current()) {
				setListing({ ...listing, channel: used });
				setStatus(
					copy
						? "Image copied to your clipboard."
						: "Saved to Downloads / lyra.",
				);
			}
		});
	}

	const disabled = pending !== "";
	const renderFile = ({ item: entry }: { item: RemoteFile }) => {
		if (!target || !listing) return null;
		return (
			<Pressable
				accessibilityRole="button"
				disabled={disabled}
				key={entry.name}
				style={[s.row, { paddingVertical: 10 }]}
				onPress={() =>
					entry.directory
						? browse(target, [...path, entry.name], undefined, listing.grant)
						: setFile(entry)
				}
			>
				<Symbol name={entry.directory ? "folder" : "file"} size={19} />
				<View style={{ flex: 1 }}>
					<Text style={s.buttonText}>{entry.name}</Text>
					{!entry.directory && <Text style={s.small}>{bytes(entry.size)}</Text>}
				</View>
				<Symbol
					name={entry.directory ? "chevron-right" : "more-horizontal"}
					size={17}
				/>
			</Pressable>
		);
	};
	const intro = (
		<>
			{!running ? (
				<View style={s.empty}>
					<Text style={s.body}>
						Start connections to browse a paired computer.
					</Text>
					<Button
						title="Start connections"
						primary
						onPress={() => run(start)}
					/>
				</View>
			) : !peer ? (
				<View style={s.empty}>
					<Symbol name="folder" size={32} />
					<Text style={s.body}>
						{peers.length
							? "Choose a computer to browse its files."
							: "Pair a computer in Devices to browse its files."}
					</Text>
					{peers.length > 0 && (
						<Button
							title="Choose device"
							primary
							onPress={() => setChoosing(true)}
						/>
					)}
				</View>
			) : (
				<View style={{ gap: 10 }}>
					<Text style={s.h2}>{peer.device.name}</Text>
					<Text style={s.small}>
						{listing
							? transferChannels[listing.channel]
							: choices[target!.channel]}
					</Text>
					{error ? (
						<Text
							accessibilityLiveRegion="polite"
							style={[s.body, { color: colors.error }]}
						>
							{error}
						</Text>
					) : null}
					{status ? (
						<Text accessibilityLiveRegion="polite" style={s.body}>
							{status}
						</Text>
					) : null}
					{pending ? (
						<View
							style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
						>
							<ActivityIndicator size="small" color={colors.fg} />
							<Text accessibilityLiveRegion="polite" style={s.body}>
								{pending}
							</Text>
						</View>
					) : null}
					{listing && target ? (
						<>
							<View style={[s.row, { paddingVertical: 8 }]}>
								{path.length > 0 && (
									<Button
										title="Up"
										disabled={disabled}
										onPress={() =>
											browse(
												target,
												path.slice(0, -1),
												undefined,
												listing.grant,
											)
										}
									/>
								)}
								<Text style={[s.body, { flex: 1 }]}>
									{[listing.root, ...path].join(" / ")}
								</Text>
								<Button
									title="Refresh"
									disabled={disabled}
									onPress={() =>
										browse(
											target,
											path,
											undefined,
											path.length ? listing.grant : undefined,
										)
									}
								/>
							</View>
							{listing.entries.length === 0 && (
								<Text style={s.body}>This folder is empty.</Text>
							)}
						</>
					) : target && !disabled ? (
						<Button title="Try again" onPress={() => browse(target, [])} />
					) : null}
				</View>
			)}
		</>
	);
	const footer =
		listing && target ? (
			<View style={{ gap: 10 }}>
				{listing.next && (
					<Button
						title="Load more"
						disabled={disabled}
						onPress={() => browse(target, path, listing.next!, listing.grant)}
					/>
				)}
				{error && path.length > 0 && (
					<Button
						title="Open computer"
						disabled={disabled}
						onPress={() => browse(target, [])}
					/>
				)}
			</View>
		) : null;
	return (
		<Page
			title="Files"
			action={
				peer && (
					<Button
						title="Change device"
						disabled={disabled}
						onPress={() => setChoosing(true)}
					/>
				)
			}
			list={{
				data: running && peer ? listing?.entries ?? [] : [],
				renderItem: renderFile,
				keyExtractor: (entry) => entry.name,
				intro,
				footer,
			}}
		>
			{choosing && (
				<FilesDrawer title="Choose a device" close={() => setChoosing(false)}>
					<Text style={s.small}>Connection</Text>
					<View style={s.actions}>
						{(Object.keys(choices) as Channel[]).map((option) => (
							<Button
								key={option}
								title={choices[option]}
								primary={option === channel}
								onPress={() => setChannel(option)}
							/>
						))}
					</View>
					{peers.map(({ device }) => (
						<Pressable
							key={device.id}
							accessibilityRole="button"
							style={s.row}
							onPress={() => choose(device.id)}
						>
							<Symbol name="monitor" size={19} />
							<Text style={[s.buttonText, { flex: 1 }]}>{device.name}</Text>
							<Symbol name="chevron-right" size={17} />
						</Pressable>
					))}
				</FilesDrawer>
			)}
			{file && (
				<FilesDrawer title={file.name} close={() => setFile(undefined)}>
					<Text style={s.small}>{bytes(file.size)}</Text>
					<View style={s.actions}>
						<Button
							title="Download"
							primary
							onPress={() => fetch(file, false)}
						/>
						{/\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name) &&
							file.size <= 25 * 1024 * 1024 && (
								<Button title="Copy image" onPress={() => fetch(file, true)} />
							)}
					</View>
				</FilesDrawer>
			)}
		</Page>
	);
}

function FilesDrawer({
	title,
	close,
	children,
}: {
	title: string;
	close: () => void;
	children: ReactNode;
}) {
	const { s, colors } = useTheme();
	const insets = useSafeAreaInsets();
	return (
		<Modal
			transparent
			animationType="fade"
			statusBarTranslucent
			navigationBarTranslucent
			onRequestClose={close}
		>
			<GestureHandlerRootView style={{ flex: 1 }}>
				<BottomSheet
					index={0}
					snapPoints={["55%"]}
					enableDynamicSizing={false}
					enablePanDownToClose
					onClose={close}
					backgroundStyle={{ backgroundColor: colors.surface }}
					handleIndicatorStyle={{ backgroundColor: colors.secondary }}
					backdropComponent={(props) => (
						<BottomSheetBackdrop
							{...props}
							appearsOnIndex={0}
							disappearsOnIndex={-1}
							pressBehavior="close"
						/>
					)}
				>
					<BottomSheetScrollView
						contentContainerStyle={{
							padding: 20,
							paddingBottom: insets.bottom + 20,
							gap: 12,
						}}
					>
						<View
							style={{ flexDirection: "row", alignItems: "center", gap: 12 }}
						>
							<Text style={[s.h2, { flex: 1 }]}>{title}</Text>
							<Button title="Close" onPress={close} />
						</View>
						{children}
					</BottomSheetScrollView>
				</BottomSheet>
			</GestureHandlerRootView>
		</Modal>
	);
}
