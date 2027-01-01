import type { Metadata } from "next";
import { Inter } from "next/font/google";
import "./globals.css";
import { Providers } from "./providers";
import { ServiceWorkerRegistration } from "@/components/ServiceWorkerRegistration";
import { NativeAppBridge } from "@/components/auth/NativeAppBridge";
import { GoogleAnalytics } from "@/components/GoogleAnalytics";
import { JsonLd } from "@/components/seo/JsonLd";
import { ORGANIZATION_SCHEMA, SITE_DESCRIPTION, SITE_NAME, SITE_TITLE, SITE_URL, ogImage } from "@/lib/seo";

const inter = Inter({ subsets: ["latin"] });

export const metadata: Metadata = {
  // The fallback for every page that does not set its own. `template` means a
  // page can say "Calendar" and the tab reads "Calendar · Soocify" without each
  // one repeating the brand.
  title: {
    default: SITE_TITLE,
    template: "%s · Soocify",
  },
  description: SITE_DESCRIPTION,
  metadataBase: new URL(SITE_URL),
  applicationName: SITE_NAME,
  // No canonical here on purpose: a canonical set at the root is inherited by every
  // page that forgets its own, which tells search engines they are all the home page.
  openGraph: {
    type: "website",
    siteName: SITE_NAME,
    locale: "en_US",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    images: [ogImage()],
  },
  twitter: {
    card: "summary_large_image",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    images: [ogImage().url],
  },
  robots: {
    index: true,
    follow: true,
    googleBot: { index: true, follow: true, "max-image-preview": "large", "max-snippet": -1 },
  },
  formatDetection: { telephone: false, email: false, address: false },
  // PNG sizes first: Google's favicon service (which connector lists such as
  // Claude's use) prefers a square PNG in a multiple of 48px over an SVG.
  icons: {
    icon: [
      { url: "/icon-192.png", type: "image/png", sizes: "192x192" },
      { url: "/favicon.svg", type: "image/svg+xml" },
    ],
    shortcut: "/favicon.ico",
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" data-scroll-behavior="smooth">
      <body className={inter.className} suppressHydrationWarning>
        <JsonLd
          data={[
            ORGANIZATION_SCHEMA,
            {
              "@type": "WebSite",
              "@id": `${SITE_URL}/#website`,
              url: SITE_URL,
              name: SITE_NAME,
              description: SITE_DESCRIPTION,
              publisher: { "@id": ORGANIZATION_SCHEMA["@id"] },
              inLanguage: "en",
            },
          ]}
        />
        <Providers>
          <GoogleAnalytics />
          <ServiceWorkerRegistration />
          <NativeAppBridge />
          {children}
        </Providers>
      </body>
    </html>
  );
}
