import type { Metadata } from "next";
import { PwaInstallAction } from "../../components/pwa-install";
import { ScreenHeading } from "../../components/screens";

export const metadata: Metadata = { title: "Momentum · Install" };

export default function InstallPage() {
  return (
    <>
      <ScreenHeading
        title="Install Momentum"
        description="Set up the Android launcher and offline work."
      />
      <PwaInstallAction />
    </>
  );
}
