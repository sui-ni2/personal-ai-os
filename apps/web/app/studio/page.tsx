import type { Metadata } from "next";
import { StudioShowcase } from "@/components/studio/studio-showcase";
import "./studio.css";

export const metadata: Metadata = { title: "Personal AI · Studio" };

export default function StudioPage() {
  return <StudioShowcase />;
}
