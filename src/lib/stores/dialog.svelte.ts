export type DialogVariant = 'danger' | 'warning' | 'info' | 'error' | 'success';

export interface DialogRequest {
	mode: 'confirm' | 'alert';
	title: string;
	message: string;
	confirmText: string;
	cancelText: string;
	variant: DialogVariant;
}

class DialogStore {
	current = $state<DialogRequest | null>(null);
	private resolver: ((value: boolean) => void) | null = null;

	confirm(opts: {
		title?: string;
		message: string;
		confirmText?: string;
		cancelText?: string;
		variant?: DialogVariant;
	}): Promise<boolean> {
		if (this.resolver) {
			this.resolver(false);
			this.resolver = null;
		}
		this.current = {
			mode: 'confirm',
			title: opts.title || 'Confirmar ação',
			message: opts.message,
			confirmText: opts.confirmText || 'Confirmar',
			cancelText: opts.cancelText || 'Cancelar',
			variant: opts.variant || 'danger'
		};
		return new Promise<boolean>((resolve) => {
			this.resolver = resolve;
		});
	}

	alert(opts: {
		title?: string;
		message: string;
		confirmText?: string;
		variant?: DialogVariant;
	}): Promise<void> {
		if (this.resolver) {
			this.resolver(false);
			this.resolver = null;
		}
		this.current = {
			mode: 'alert',
			title: opts.title || 'Aviso',
			message: opts.message,
			confirmText: opts.confirmText || 'Entendi',
			cancelText: '',
			variant: opts.variant || 'error'
		};
		return new Promise<void>((resolve) => {
			this.resolver = () => resolve();
		});
	}

	close(accepted: boolean) {
		const res = this.resolver;
		this.resolver = null;
		this.current = null;
		res?.(accepted);
	}
}

export const dialog = new DialogStore();
