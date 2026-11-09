import { useEffect, useRef, useState } from "react";
import { NativeVideo } from "./NativeVideo";
import { Chrome } from "./Chrome";
export function Viewer() {
	const video = useRef<HTMLVideoElement>(null);
	const [nativeUrl, setNativeUrl] = useState<string>();
	const [name, setName] = useState("Screen");
	const [phone, setPhone] = useState(false);
	const [rotating, setRotating] = useState(true);
	const [paused, setPaused] = useState(false);
	const [landscape, setLandscape] = useState(false);
	const [fit, setFit] = useState(true);
	useEffect(() => {
		const pixels = () =>
			document.documentElement.style.setProperty(
				"--device-pixel-border",
				`${Math.round(7 * window.devicePixelRatio) / window.devicePixelRatio}px`,
			);
		pixels();
		window.addEventListener("resize", pixels);
		return () => window.removeEventListener("resize", pixels);
	}, []);
	useEffect(() => {
		let timer: ReturnType<typeof setTimeout>;
		let source: MediaStream | undefined;
		const attach = () => {
			try {
				const data = window.opener?.lyraViewer;
				if (!data) return;
				if (data.nativeUrl) {
					setNativeUrl(data.nativeUrl);
					setName(data.name);
					setPhone(data.phone);
					return;
				}
				if (!data.stream || !video.current) return;
				setName(data.name);
				setPhone(data.phone);
				if (source !== data.stream) {
					source = data.stream;
					video.current.srcObject = data.stream;
					void video.current.play().catch(() => {});
				}
			} catch (error) {
				console.error("Viewer attachment failed", String(error));
				window.close();
			}
		};
		attach();
		const interval = setInterval(attach, 300);
		const element = video.current!;
		const resize = () => {
			if (!element.videoWidth) return;
			setRotating(true);
			setLandscape(element.videoWidth > element.videoHeight);
			clearTimeout(timer);
			timer = setTimeout(() => {
				void window.lyra.viewerSize({
					width: element.videoWidth,
					height: element.videoHeight,
					phone: !!window.opener?.lyraViewer?.phone,
				});
				timer = setTimeout(() => setRotating(false), 220);
			}, 160);
		};
		element?.addEventListener("resize", resize);
		element?.addEventListener("loadedmetadata", resize);
		return () => {
			clearInterval(interval);
			clearTimeout(timer);
			element?.removeEventListener("resize", resize);
			element?.removeEventListener("loadedmetadata", resize);
			if (element) element.srcObject = null;
		};
	}, []);
	return (
		<div
			className={`viewer-shell ${phone ? "phone-viewer" : ""} ${landscape ? "landscape" : ""}`}
		>
			<Chrome title={name} />
			<div className={`viewer-stage ${rotating ? "reorienting" : ""}`}>
				<div className={phone ? "device-frame" : "display-frame"}>
					{nativeUrl ? (
						<NativeVideo
							url={nativeUrl}
							paused={paused}
							fit={fit}
							onSize={(width, height) => {
								setRotating(true);
								setLandscape(width > height);
								void window.lyra.viewerSize({ width, height, phone: true });
								setTimeout(() => setRotating(false), 220);
							}}
							onError={(reason) => {
								void window.opener?.lyraViewer?.fail(reason);
							}}
						/>
					) : (
						<video
							ref={video}
							autoPlay
							playsInline
							muted
							style={{ objectFit: fit ? "contain" : "cover" }}
						/>
					)}
					{phone && <span className="camera-hole" />}
				</div>
				{rotating && <div className="rotation-cover">Adjusting view…</div>}
			</div>
			<div className="viewer-controls">
				<span>{name}</span>
				<button
					onClick={() => {
						if (nativeUrl) {
							setPaused((value) => !value);
							return;
						}
						const v = video.current!;
						if (v.paused) {
							void v.play();
							setPaused(false);
						} else {
							v.pause();
							setPaused(true);
						}
					}}
				>
					{paused ? "Resume view" : "Pause view"}
				</button>
				<button onClick={() => setFit(!fit)}>{fit ? "Fill" : "Fit"}</button>
				<button
					onClick={() => void document.documentElement.requestFullscreen()}
				>
					Fullscreen
				</button>
				<button
					className="danger-text"
					onClick={() => {
						void window.opener?.lyraViewer?.stop();
						window.close();
					}}
				>
					Stop
				</button>
			</div>
		</div>
	);
}
