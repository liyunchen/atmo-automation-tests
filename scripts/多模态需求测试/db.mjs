// 只读数据库访问（test01）。账号从环境变量读取，脚本只允许 SELECT/SHOW/DESCRIBE。
import { createRequire } from "node:module";
const require = createRequire(process.env.HOME + "/.config/navos-test/node/");
const mysql = require("mysql2/promise");

export async function connect(which = "backend", database) {
  const user = process.env[`NAVOS_DB_${which.toUpperCase()}_USER`], password = process.env[`NAVOS_DB_${which.toUpperCase()}_PASS`];
  if (!user) throw new Error("缺少数据库环境变量：source ~/.config/navos-test/env.sh");
  const conn = await mysql.createConnection({ host: process.env.NAVOS_DB_HOST, user, password, database, connectTimeout: 10000, dateStrings: true });
  const orig = conn.query.bind(conn);
  const guard = (sql) => { if (!/^\s*(select|show|describe|desc|explain)\b/i.test(sql)) throw new Error("只读保护：拒绝执行非查询语句 -> " + sql.slice(0, 40)); };
  conn.q = async (sql, params) => { guard(sql); const [rows] = await conn.query(sql, params); return rows; };
  return conn;
}
