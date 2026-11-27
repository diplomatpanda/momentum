import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Momentum",
    short_name: "Momentum",
    // Keep the installed app identity stable while the dashboard becomes the launch screen.
    id: "/capture",
    description:
      "A calm private workspace for saved things, projects, and quests.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#0c0f20",
    theme_color: "#0c0f20",
    icons: [
      {
        src: "/icons/momentum-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icons/momentum-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
    ],
    share_target: {
      action: "/share",
      method: "POST",
      enctype: "application/x-www-form-urlencoded",
      params: {
        title: "title",
        text: "text",
        url: "url",
      },
    },
  };
}
