import qr from "qrcode-generator";
/** A real QR matrix with a four-module quiet zone. Decoration stays outside it. */
export function pairingQr(value: string) {
	const code = qr(0, "M");
	code.addData(value, "Byte");
	code.make();
	const size = code.getModuleCount();
	const dots: { x: number; y: number }[] = [];
	for (let y = 0; y < size; y++)
		for (let x = 0; x < size; x++) {
			const finder =
				(x < 7 && y < 7) ||
				(x >= size - 7 && y < 7) ||
				(x < 7 && y >= size - 7);
			if (!finder && code.isDark(y, x)) dots.push({ x: x + 4, y: y + 4 });
		}
	return {
		size: size + 8,
		dots,
		finders: [
			{ x: 4, y: 4 },
			{ x: size - 3, y: 4 },
			{ x: 4, y: size - 3 },
		],
	};
}
