import { useViewerPresentation } from "./useViewerPresentation";
import { useEffect, useRef, useState } from "react";
import { NativeVideo } from "./NativeVideo";
import { Chrome } from "./Chrome";
import { useViewerFrame } from "./useViewerFrame";
export function Viewer() {
	const presentation = useViewerPresentation();
	const video = useRef<HTMLVideoElement>(null);
	const [nativeUrl, setNativeUrl] = useState<string>();
	const [name, setName] = useState("Screen");
	const [phone, setPhone] = useState(false);
	const [rotating, setRotating] = useState(true);
	const [paused, setPaused] = useState(false);
	const { stage, frame, onSize, landscape } = useViewerFrame(phone);
	const [fit, setFit] = useState(true);
	const currentSource = () => {
		const source = window.opener?.lyraViewer;
		return source?.nativeUrl === nativeUrl ? source : undefined;
	};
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
			onSize(element.videoWidth, element.videoHeight);
			clearTimeout(timer);
			timer = setTimeout(() => {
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
			onPointerMove={presentation.wake}
			onFocusCapture={presentation.wake}
			data-fullscreen={presentation.fullscreen}
			data-controls={presentation.controls}
			className={`viewer-shell ${phone ? "phone-viewer" : ""} ${landscape ? "landscape" : ""}`}
		>
			<Chrome title={name} />
			<div
				ref={stage}
				className={`viewer-stage ${rotating ? "reorienting" : ""}`}
			>
				<div ref={frame} className={phone ? "device-frame" : "display-frame"}>
					{nativeUrl ? (
						<NativeVideo
							url={nativeUrl}
							onEnded={() => void currentSource()?.stop()}
							onFeedback={(value) => void currentSource()?.feedback(value)}
							paused={paused}
							fit={fit}
							onSize={(width, height) => {
								setRotating(true);
								onSize(width, height);
								setTimeout(() => setRotating(false), 220);
							}}
							onError={(reason) => {
								void currentSource()?.fail(reason);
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
				<button onClick={presentation.toggle}>Fullscreen</button>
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
