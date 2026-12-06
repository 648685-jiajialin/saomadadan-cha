// 扫码打单 线上查询：服务器地址。换服务器（比如以后用中转、或搬到别的服务器）只改这里。
// publishable key 本来就是公开的（数据靠登录和行级权限保护）。
window.CHA_CONFIG = {
  servers: [
    "https://agicegacepxrpskxspan.supabase.co",   // 直连 Supabase（东京）
    // "https://sb.duoyudao.com",                 // 备用中转（连不上直连时自动用）
  ],
  key: "sb_publishable_5j7b-n7T058Yo2q6G2MiLQ_iNJXDWzM",
};
