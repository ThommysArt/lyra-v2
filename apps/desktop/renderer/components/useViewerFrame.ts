import { useCallback, useLayoutEffect, useRef, useState } from "react";

// Fit the *inside* of the frame to the decoded display size, including rotation
// and codec cropping. Window controls and borders are measured independently.
export function useViewerFrame(phone: boolean) {
	const stage = useRef<HTMLDivElement>(null);
	const frame = useRef<HTMLDivElement>(null);
	const [dimensions, setDimensions] = useState<{
		width: number;
		height: number;
	}>();
	const onSize = useCallback((width: number, height: number) => {
		setDimensions((old) =>
			old?.width === width && old.height === height ? old : { width, height },
		);
	}, []);
	useLayoutEffect(() => {
		const container = stage.current,
			device = frame.current;
		if (!container || !device || !dimensions) return;
		let previous = "";
		const layout = () => {
			const style = getComputedStyle(device),
				parentStyle = getComputedStyle(container);
			const horizontal =
				parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
			const vertical =
				parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
			const padX =
				parseFloat(parentStyle.paddingLeft) +
				parseFloat(parentStyle.paddingRight);
			const padY =
				parseFloat(parentStyle.paddingTop) +
				parseFloat(parentStyle.paddingBottom);
			const ratio = dimensions.width / dimensions.height;
			const height = Math.max(
				0,
				Math.min(
					container.clientHeight - padY - vertical,
					(container.clientWidth - padX - horizontal) / ratio,
				),
			);
			device.style.width = `${height * ratio + horizontal}px`;
			device.style.height = `${height + vertical}px`;
			const shell = container.closest<HTMLElement>(".viewer-shell")!;
			const insetX =
				shell.clientWidth - container.clientWidth + padX + horizontal;
			const insetY =
				shell.clientHeight - container.clientHeight + padY + vertical;
			const signature = `${insetX}:${insetY}`;
			if (signature !== previous) {
				previous = signature;
				void window.lyra.viewerSize({ ...dimensions, phone, insetX, insetY });
			}
		};
		const observer = new ResizeObserver(layout);
		observer.observe(container);
		layout();
		return () => observer.disconnect();
	}, [dimensions, phone]);
	return {
		stage,
		frame,
		onSize,
		landscape: !!dimensions && dimensions.width > dimensions.height,
	};
}
