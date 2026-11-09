import React, { memo } from "react";
import { pairingQr } from "@lyra-v2/protocol/qr";
export const PairingQr = memo(function PairingQr({ value }: { value: string }) {
	const qr = pairingQr(value);
	return (
		<div className="qr-art">
			<svg
				role="img"
				aria-label="Pairing QR code"
				viewBox={`0 0 ${qr.size} ${qr.size}`}
			>
				<rect width={qr.size} height={qr.size} rx="9" fill="#fafafa" />
				{qr.dots.map((p) => (
					<rect
						key={`${p.x}-${p.y}`}
						x={p.x + 0.06}
						y={p.y + 0.06}
						width=".88"
						height=".88"
						rx=".36"
						fill="#171717"
					/>
				))}
				{qr.finders.map((p) => (
					<g key={`${p.x}-${p.y}`}>
						<rect x={p.x} y={p.y} width="7" height="7" rx="2" fill="#171717" />
						<rect
							x={p.x + 1}
							y={p.y + 1}
							width="5"
							height="5"
							rx="1.3"
							fill="#fafafa"
						/>
						<rect
							x={p.x + 2}
							y={p.y + 2}
							width="3"
							height="3"
							rx=".8"
							fill="#171717"
						/>
					</g>
				))}
			</svg>
		</div>
	);
});
