import { useEffect, useState } from "react";
import { Chrome } from "./Chrome";
import { Button } from "./ui/button";
import { NativeVideo } from "./NativeVideo";
export function AirPlayViewer() {
	const [info, setInfo] = useState({
		state: "listening",
		name: "Lyra AirPlay",
		password: "",
		error: "",
		url: "",
	});
	const [error, setError] = useState("");
	const [paused, setPaused] = useState(false);
	const [fit, setFit] = useState(true);
	const [landscape, setLandscape] = useState(false);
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
			if (live) timer = setTimeout(poll, 1000);
		};
		void poll();
		return () => {
			live = false;
			clearTimeout(timer);
		};
	}, []);
	return (
		<div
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
					onClick={() => void document.documentElement.requestFullscreen()}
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
			<div className="viewer-stage">
				<div className="device-frame">
					{info.url && (
						<NativeVideo
							url={info.url}
							paused={paused}
							fit={fit}
							inferDimensions
							onError={setError}
							onSize={(width, height) => {
								setLandscape(width > height);
								void window.lyra.viewerSize({ width, height, phone: true });
							}}
						/>
					)}
					<span className="camera-hole" />
				</div>
			</div>
			{info.state !== "sharing" && (
				<p style={{ textAlign: "center" }}>
					Choose {info.name} on your phone. AirPlay password: {info.password}
				</p>
			)}
			{!!(error || info.error) && <p role="alert">{error || info.error}</p>}
		</div>
	);
}
