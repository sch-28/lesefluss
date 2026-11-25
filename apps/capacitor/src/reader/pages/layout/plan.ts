/** The pages kept around `current`, nearest first, the next before the previous. */
export function nearestFirst(current: number, pageCount: number, radius: number): number[] {
	const order = [current];
	for (let step = 1; step <= radius; step++) {
		if (current + step < pageCount) order.push(current + step);
		if (current - step >= 0) order.push(current - step);
	}
	return order;
}
