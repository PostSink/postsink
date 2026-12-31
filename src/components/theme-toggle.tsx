import { RiComputerLine, RiMoonLine, RiSunLine } from "@remixicon/react";
import { useTheme } from "next-themes";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

/** Light, dark or the system's choice, on this device. */
export function ThemeToggle({ variant = "ghost", side }: { variant?: "ghost" | "outline"; side?: "top" | "right" | "bottom" | "left" }) {
  const { setTheme, theme } = useTheme();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant={variant} size="icon" aria-label="Theme: light or dark" title="Theme">
          <RiSunLine className="scale-100 rotate-0 transition-all dark:scale-0 dark:-rotate-90" />
          <RiMoonLine className="absolute scale-0 rotate-90 transition-all dark:scale-100 dark:rotate-0" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side={side}>
        <DropdownMenuItem onClick={() => setTheme("light")} data-active={theme === "light"}><RiSunLine /> Light</DropdownMenuItem>
        <DropdownMenuItem onClick={() => setTheme("dark")} data-active={theme === "dark"}><RiMoonLine /> Dark</DropdownMenuItem>
        <DropdownMenuItem onClick={() => setTheme("system")} data-active={theme === "system"}><RiComputerLine /> System</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
