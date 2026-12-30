import { Button } from "@cloudflare/kumo";
import { PaperclipIcon, XIcon } from "@phosphor-icons/react";
import { useRef } from "react";
import type { ComposeAttachment } from "~/lib/attachments";
import { formatBytes } from "~/lib/utils";

export default function ComposeAttachments({ files, onChange, disabled }: {
	files: ComposeAttachment[];
	onChange: (files: ComposeAttachment[]) => void;
	disabled: boolean;
}) {
	const input = useRef<HTMLInputElement>(null);
	return (
		<div className="flex flex-wrap items-center gap-2">
			<input ref={input} type="file" multiple hidden aria-label="Choose attachments" disabled={disabled}
				onChange={event => {
					const chosen = Array.from(event.currentTarget.files ?? []);
					if (chosen.length) onChange([...files, ...chosen]);
					event.currentTarget.value = "";
				}}
			/>
			<Button type="button" variant="ghost" size="sm" icon={<PaperclipIcon size={16} />}
				disabled={disabled} onClick={() => input.current?.click()}>
				Attach files
			</Button>
			{files.map((file, i) => {
				const name = "filename" in file ? file.filename : file.name;
				return (
					<div key={i} className="flex items-center gap-1 rounded-md border border-kumo-line px-2 py-1 text-xs">
						<span className="max-w-32 truncate" title={name}>{name}</span>
						<span className="text-kumo-subtle">{formatBytes(file.size)}</span>
						<button type="button" className="p-1 cursor-pointer" disabled={disabled}
							aria-label={`Remove ${name}`} onClick={() => onChange(files.filter((_, index) => index !== i))}>
							<XIcon size={14} />
						</button>
					</div>
				);
			})}
		</div>
	);
}
