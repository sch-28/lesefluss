import type React from "react";
import { Section } from "../section-header";

export function SettingsSection({
	title,
	hint,
	action,
	className,
	children,
	"data-testid": testId,
}: {
	title?: string;
	hint?: string;
	action?: React.ReactNode;
	className?: string;
	children: React.ReactNode;
	"data-testid"?: string;
}) {
	return (
		<Section
			title={title}
			subtitle={hint}
			aside={action}
			headerClassName="px-4"
			className={className}
			data-testid={testId}
		>
			<div className="flex flex-col divide-y divide-border">{children}</div>
		</Section>
	);
}
