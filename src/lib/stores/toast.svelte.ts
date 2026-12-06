export interface ToastItem {
	id: string;
	type: 'success' | 'error' | 'info' | 'warning';
	message: string;
}

class ToastStore {
	items = $state<ToastItem[]>([]);

	push(_message: string, _type: ToastItem['type'] = 'info', _duration = 3800) {
		// Toast notifications disabled globally.
	}

	success(_message: string) {}

	error(_message: string) {}

	info(_message: string) {}

	warning(_message: string) {}

	dismiss(_id: string) {}
}

export const toast = new ToastStore();
