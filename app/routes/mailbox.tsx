// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0
// Modified by the satoru-labs/agentic-inbox contributors.

import { useEffect, useRef, useState } from "react";
import { Outlet, useLocation, useParams } from "react-router";
import AgentSidebar from "~/components/AgentSidebar";
import ComposeEmail from "~/components/ComposeEmail";
import Header from "~/components/Header";
import Sidebar from "~/components/Sidebar";
import { useMailbox } from "~/queries/mailboxes";
import { useUIStore } from "~/hooks/useUIStore";

export default function MailboxRoute() {
	const { mailboxId } = useParams<{ mailboxId: string }>();
	const location = useLocation();
	const [wide, setWide] = useState(false);
	const [showMobileAgent, setShowMobileAgent] = useState(false);
	// Prefetch mailbox data for child components
	useMailbox(mailboxId);
	const prevMailboxIdRef = useRef<string | undefined>(undefined);
	const {
		isSidebarOpen,
		closeSidebar,
		isAgentPanelOpen,
		toggleAgentPanel,
		isComposing,
		closePanel,
		closeComposeModal,
	} = useUIStore();

	useEffect(() => {
		const media = window.matchMedia("(min-width: 64rem)");
		const update = () => setWide(media.matches);
		update();
		media.addEventListener("change", update);
		return () => media.removeEventListener("change", update);
	}, []);

	useEffect(() => {
		setShowMobileAgent(false);
	}, [location.key, wide, isComposing, isSidebarOpen]);

	useEffect(() => {
		if (
			prevMailboxIdRef.current &&
			mailboxId &&
			prevMailboxIdRef.current !== mailboxId
		) {
			closePanel();
			closeComposeModal();
			closeSidebar();
		}

		prevMailboxIdRef.current = mailboxId;
	}, [mailboxId, closeComposeModal, closePanel, closeSidebar]);

	return (
		<div className="flex h-dvh overflow-hidden">
			{/* Mobile sidebar overlay backdrop */}
			{isSidebarOpen && (
				<div
					className="fixed inset-0 z-30 bg-black/30 md:hidden"
					onClick={closeSidebar}
					onKeyDown={(e) => e.key === "Escape" && closeSidebar()}
					role="button"
					tabIndex={-1}
					aria-label="Close sidebar"
				/>
			)}

			{/* Sidebar: hidden on mobile by default, shown as overlay when open */}
			<div
				className={`fixed inset-y-0 left-0 z-40 w-64 transform transition-transform duration-200 ease-in-out md:relative md:translate-x-0 md:z-0 ${
					isSidebarOpen ? "translate-x-0" : "-translate-x-full"
				}`}
			>
				<Sidebar />
			</div>

			{/* Main content */}
			<div className="flex-1 flex flex-col min-w-0 bg-kumo-base">
				<Header
					isAgentPanelOpen={wide ? isAgentPanelOpen : showMobileAgent}
					toggleAgentPanel={wide ? toggleAgentPanel : () => setShowMobileAgent(open => !open)}
				/>
				<main hidden={!wide && showMobileAgent} className="flex-1 overflow-hidden">
					<Outlet />
				</main>
				{!wide && showMobileAgent && (
					<div className="flex-1 min-h-0 overflow-hidden">
						<AgentSidebar />
					</div>
				)}
			</div>

			{/* Agent + MCP sidebar -- togglable on desktop */}
			{wide && isAgentPanelOpen && (
				<div className="hidden lg:flex w-[380px] shrink-0 border-l border-kumo-line flex-col bg-kumo-base overflow-hidden">
					<AgentSidebar />
				</div>
			)}

			<ComposeEmail />
		</div>
	);
}
