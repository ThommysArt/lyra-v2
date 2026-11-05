import { useEffect, useState } from "react";
export function Chrome({ title = "" }: { title?: string }) {
	const [info, setInfo] = useState({
		side: "right",
		platform: "linux",
		maximized: false,
	});
	useEffect(() => {
		void window.lyra.chromeInfo().then((value) => {
			setInfo(value);
			document.documentElement.dataset.platform = value.platform;
		});
	}, []);
	const order =
		info.side === "left"
			? ["close", "minimize", "maximize"]
			: ["minimize", "maximize", "close"];
	return (
		<div
			className={`chrome ${info.side}`}
			onDoubleClick={() => void window.lyra.windowAction("maximize")}
		>
			<span className="chrome-title">{title}</span>
			<div
				className={`window-controls ${info.platform === "darwin" ? "mac" : ""}`}
			>
				{order.map((action) => (
					<button
						key={action}
						className={action === "close" ? "close" : ""}
						data-action={action}
						title={action[0].toUpperCase() + action.slice(1)}
						aria-label={`${action[0].toUpperCase() + action.slice(1)} window`}
						onClick={() => void window.lyra.windowAction(action)}
					>
						<svg viewBox="0 0 16 16">
							{action === "minimize" ? (
								<path d="M3 8h10" />
							) : action === "maximize" ? (
								<rect x="4" y="4" width="8" height="8" rx="1" />
							) : (
								<path d="m4 4 8 8m0-8-8 8" />
							)}
						</svg>
					</button>
				))}
			</div>
		</div>
	);
}
