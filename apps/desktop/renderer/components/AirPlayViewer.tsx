import { useViewerPresentation } from "./useViewerPresentation";
import { useEffect, useState } from "react";
import { Chrome } from "./Chrome";
import { Button } from "./ui/button";
import { NativeVideo } from "./NativeVideo";
import { useViewerFrame } from "./useViewerFrame";
export function AirPlayViewer() {
 const presentation = useViewerPresentation();
	const [info, setInfo] = useState({
		state: "listening",
		name: "Lyra AirPlay",
		password: "",
		error: "",
		url: "",
		session: 0,
	});
	const [error, setError] = useState("");
	const [paused, setPaused] = useState(false);
	const [fit, setFit] = useState(true);
	const { stage, frame, onSize, landscape } = useViewerFrame(true);
	useEffect(() => {
		setError("");
		setPaused(false);
	}, [info.session]);
	useEffect(() => {
		let live = true,
			timer: ReturnType<typeof setTimeout>;
		const poll = async () => {
			try {
				const next = await window.lyra.airplayReceiver({ cmd: "status" });
				if (live) setInfo(next);
			} catch (e) {
				if (live) setError(String(e));
			}
			if (live) timer = setTimeout(poll, 500);
		};
		void poll();
		return () => {
			live = false;
			clearTimeout(timer);
		};
	}, []);
	return (
		<div
            onPointerMove={presentation.wake}
            onFocusCapture={presentation.wake}
            data-fullscreen={presentation.fullscreen}
            data-controls={presentation.controls}
			className={`viewer-shell airplay-viewer phone-viewer ${landscape ? "landscape" : ""}`}
		>
			<Chrome title="AirPlay screen" />
			<div className="viewer-controls">
				<span>{info.name}</span>
				<Button variant="outline" size="sm" onClick={() => setPaused(!paused)}>
					{paused ? "Resume" : "Pause"}
				</Button>
				<Button variant="outline" size="sm" onClick={() => setFit(!fit)}>
					{fit ? "Fill" : "Fit"}
				</Button>
				<Button
					variant="outline"
					size="sm"
					onClick={presentation.toggle}
				>
					Fullscreen
				</Button>
				<Button
					variant="outline"
					size="sm"
					onClick={() => {
						void window.lyra.airplayReceiver({ cmd: "stop" });
						window.close();
					}}
				>
					Stop
				</Button>
			</div>
			<div className="viewer-stage" ref={stage}>
				<div
					className="device-frame"
					ref={frame}
					style={{
						visibility: info.state === "sharing" ? "visible" : "hidden",
					}}
				>
					{info.url && (
						<NativeVideo
							key={info.session}
							url={info.url}
							paused={paused}
							fit={fit}
							inferDimensions
							onError={setError}
							onEnded={() => setError("")}
							onSize={onSize}
						/>
					)}
					<span className="camera-hole" />
				</div>
				{info.state !== "sharing" && (
					<div className="airplay-waiting" role="status">
						<div className="airplay-code-card">
							<p>Choose {info.name} on your phone</p>
							<p>AirPlay code</p>
							<strong aria-label="AirPlay code">{info.password || "…"}</strong>
						</div>
					</div>
				)}
			</div>
			{!!(error || info.error) && <p role="alert">{error || info.error}</p>}
		</div>
	);
}
