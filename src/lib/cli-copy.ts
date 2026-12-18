import { toast } from "sonner";
export async function copyCliText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success("已复制");
    return;
  } catch {
    // 内网 HTTP 页面可能没有 Clipboard API。
    const field = document.createElement("textarea");
    field.value = text;
    field.style.cssText = "position:fixed;top:0;opacity:0";
    document.body.append(field);
    try {
      field.select();
      if (!document.execCommand("copy")) throw Error();
      toast.success("已复制");
    } catch {
      toast.error("请手动复制");
    } finally {
      field.remove();
    }
  }
}
