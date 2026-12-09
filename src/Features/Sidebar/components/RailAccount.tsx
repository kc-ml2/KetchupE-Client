import { useContext } from "react";
import { LuSun, LuMoon } from "react-icons/lu";
import { ThemeContext } from "@Contexts/ThemeContext";

const RailAccount = (): React.JSX.Element => {
  const theme = useContext(ThemeContext);
  const buttonClass = "flex h-11 w-12 items-center justify-center rounded-lg text-[#A1A1AA] hover:bg-[#27272A] hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#0066FF]";

  return (
    <div aria-label="테마" className="mt-auto flex flex-col items-center gap-1 border-t border-[#27272A] pt-3">
      {theme && (
        <button type="button" aria-label={theme.theme === "dark" ? "라이트 테마로 전환" : "다크 테마로 전환"} title={theme.theme === "dark" ? "라이트 테마로 전환" : "다크 테마로 전환"} onClick={theme.toggleTheme} className={buttonClass}>
          {theme.theme === "dark" ? <LuSun className="h-5 w-5" aria-hidden /> : <LuMoon className="h-5 w-5" aria-hidden />}
        </button>
      )}
    </div>
  );
};

export default RailAccount;
