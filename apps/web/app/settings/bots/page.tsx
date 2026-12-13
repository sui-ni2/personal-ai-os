import type { Metadata } from "next";
import { PageHeading } from "@/components/page-heading";
import { BotManagementWorkspace } from "@/components/studio/bot-management-workspace";

export const metadata: Metadata = { title: "伙伴与协作规则 · Studio" };

export default function StudioBotSettingsPage() {
  return <div className="page-frame-wide">
    <PageHeading title="伙伴与协作规则" description="管理 AI 伙伴的职务、模型、工具授权与默认协作规则。" />
    <BotManagementWorkspace />
  </div>;
}
