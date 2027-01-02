import {
	bytes,
	transferChannels,
	type Device,
	type RemoteFilePage,
} from "@lyra-v2/protocol";
import { ArrowUp, Download, File, Folder, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";

export function RemoteFiles({ device }: { device: Device }) {
	const [open, setOpen] = useState(false);
	return (
		<>
			<Button variant="outline" onClick={() => setOpen(true)}>
				<Folder /> Browse files
			</Button>
			<Dialog open={open} onOpenChange={setOpen}>
				{open && <Browser device={device} />}
			</Dialog>
		</>
	);
}

function Browser({ device }: { device: Device }) {
	const [path, setPath] = useState<string[]>([]);
	const [listing, setListing] = useState<RemoteFilePage>();
	const [pending, setPending] = useState("");
	const [error, setError] = useState("");
	const [saved, setSaved] = useState("");
	const list = useRef<HTMLDivElement>(null);
	const peerId = device.id;

	async function perform(message: string, work: () => Promise<void>) {
		setError("");
		setSaved("");
		setPending(message);
		try {
			await work();
		} catch (e) {
			const message = e instanceof Error ? e.message : String(e);
			if (/Files access (is disabled|changed)/.test(message)) {
				setListing(undefined);
				setPath([]);
			}
			setError(
				message.replace(/^Error invoking remote method .*?: Error: /, ""),
			);
		} finally {
			setPending("");
		}
	}

	function browse(folder: string[], after?: string) {
		void perform("Opening folder…", async () => {
			const page: RemoteFilePage = await window.lyra.command({
				action: "listRemoteFiles",
				peerId,
				path: folder,
				after,
				grant: listing?.grant,
			});
			setPath(folder);
			setListing(
				after && listing
					? { ...page, entries: [...listing.entries, ...page.entries] }
					: page,
			);
			if (!after) list.current?.scrollTo(0, 0);
		});
	}

	useEffect(() => {
		browse([]);
	}, []);

	function download(name: string) {
		if (!listing) return;
		void perform(`Downloading ${name}…`, async () => {
			const result = await window.lyra.downloadRemoteFile(
				peerId,
				[...path, name],
				listing.grant,
			);
			if (result)
				setSaved(
					`Saved ${result.name} via ${transferChannels[result.channel]}`,
				);
		});
	}

	return (
		<DialogContent className="sm:max-w-2xl grid-cols-1 gap-3">
			<DialogHeader>
				<DialogTitle className="truncate pr-10">
					Files on {device.name}
				</DialogTitle>
				<span className="text-muted-foreground text-xs">
					Read only {listing && ` · ${transferChannels[listing.channel]}`}
				</span>
			</DialogHeader>
			<div className="flex items-center gap-2 min-w-0">
				<Button
					variant="outline"
					size="icon-sm"
					aria-label="Up one folder"
					disabled={!path.length || !!pending}
					onClick={() => browse(path.slice(0, -1))}
				>
					<ArrowUp />
				</Button>
				<Button
					variant="ghost"
					size="sm"
					disabled={!!pending}
					onClick={() => browse([])}
				>
					Computer
				</Button>
				<span
					className="flex-1 truncate text-muted-foreground text-left"
					dir="rtl"
					title={path.join(" / ")}
				>
					<bdi>{path.join(" / ")}</bdi>
				</span>
				<Button
					variant="outline"
					size="icon-sm"
					aria-label="Refresh folder"
					disabled={!!pending}
					onClick={() => browse(path)}
				>
					<RefreshCw />
				</Button>
			</div>
			<div
				ref={list}
				className="h-[45vh] overflow-y-auto divide-y divide-border border-y border-border"
				aria-busy={!!pending}
			>
				{listing?.entries.map(({ name, directory, size }) => (
					<Button
						key={name}
						variant="ghost"
						className="flex w-full rounded-lg justify-start gap-3 h-10"
						title={name}
						disabled={!!pending}
						aria-label={directory ? `Open folder ${name}` : `Download ${name}`}
						onClick={() =>
							directory ? browse([...path, name]) : download(name)
						}
					>
						{directory ? <Folder /> : <File />}
						<bdi className="truncate">{name}</bdi>
						{!directory && (
							<>
								<span className="ml-auto text-xs text-muted-foreground">
									{bytes(size)}
								</span>
								<Download />
							</>
						)}
					</Button>
				))}
				{listing?.next && (
					<Button
						className="w-full"
						variant="ghost"
						disabled={!!pending}
						onClick={() => browse(path, listing.next!)}
					>
						Load more
					</Button>
				)}
				{!pending && !error && !listing?.entries.length && (
					<p className="py-8 text-center text-muted-foreground">
						This folder is empty.
					</p>
				)}
			</div>
			{error ? (
				<p role="alert" className="text-destructive break-words">
					{error}
				</p>
			) : (
				<p role="status" className="truncate text-xs text-muted-foreground">
					{pending || saved || "Select a file to save a copy on this computer."}
				</p>
			)}
		</DialogContent>
	);
}
