import { useCallback, useEffect, useRef, useState } from "react";
export function useViewerPresentation() {
	const [fullscreen, setFullscreen] = useState(false);
	const [controls, setControls] = useState(true);
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
	const wake = useCallback(() => {
		setControls(true);
		clearTimeout(timer.current);
		timer.current = setTimeout(() => setControls(false), 2500);
	}, []);
	useEffect(() => {
		let live = true;
		void window.lyra.chromeInfo().then((info) => {
			if (live) setFullscreen(info.fullscreen);
		});
		const off = window.lyra.onPresentation((value) => {
			setFullscreen(value);
			wake();
		});
		const changed = () => {
			if (document.fullscreenElement) setFullscreen(true);
			else
				void window.lyra
					.chromeInfo()
					.then((info) => setFullscreen(info.fullscreen));
		};
		document.addEventListener("fullscreenchange", changed);
		return () => {
			live = false;
			off();
			clearTimeout(timer.current);
			document.removeEventListener("fullscreenchange", changed);
		};
	}, [wake]);
	useEffect(() => {
		const key = (event: KeyboardEvent) => {
			if (event.repeat) return;
			if (
				event.key === "F11" ||
				(event.key === "Escape" && (fullscreen || document.fullscreenElement))
			) {
				event.preventDefault();
				event.stopPropagation();
				if (document.fullscreenElement) void document.exitFullscreen();
				void window.lyra.windowAction(
					event.key === "F11" ? "fullscreen" : "exitFullscreen",
				);
			}
		};
		window.addEventListener("keydown", key, true);
		return () => window.removeEventListener("keydown", key, true);
	}, [fullscreen]);
	return {
		fullscreen,
		controls,
		wake,
		toggle: () => void window.lyra.windowAction("fullscreen"),
	};
}
