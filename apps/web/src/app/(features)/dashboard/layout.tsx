"use client";

// import { SyncUserOnLoad } from "@/components/feature-pages/dashboard"; // Temporarily disabled for testing without authentication

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <>
      {/* <SyncUserOnLoad /> */} {/* Temporarily disabled for testing without authentication */}
      {children}
    </>
  );
}
