-- Fresh libSQL / Turso database only. No DROP, no passwords, no sample employee data.
PRAGMA foreign_keys = ON;
BEGIN;
CREATE TABLE IF NOT EXISTS shared (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1), rev INTEGER NOT NULL DEFAULT 1,
  inbox_rev INTEGER NOT NULL DEFAULT 1, app TEXT NOT NULL DEFAULT '{}', plan TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL COLLATE NOCASE,
  name TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('admin','sales')),
  wn TEXT UNIQUE COLLATE NOCASE, active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  team TEXT NOT NULL DEFAULT '', division TEXT NOT NULL DEFAULT '',
  plan_group TEXT NOT NULL DEFAULT '', joined TEXT NOT NULL DEFAULT '', left_on TEXT NOT NULL DEFAULT '',
  verifier TEXT NOT NULL, failures INTEGER NOT NULL DEFAULT 0, blocked_until INTEGER NOT NULL DEFAULT 0,
  CHECK((role='admin' AND wn IS NULL) OR (role='sales' AND wn IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS sales_master (
  id TEXT PRIMARY KEY, identity_key TEXT UNIQUE NOT NULL, name TEXT NOT NULL, sales_unit TEXT NOT NULL,
  area_manager TEXT NOT NULL, division_manager TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS commission_matrix (
  plan_year INTEGER NOT NULL, plan_group TEXT NOT NULL DEFAULT '', module TEXT NOT NULL,
  row_from REAL, row_rule TEXT, column_from REAL, column_rule TEXT,
  value_type TEXT NOT NULL, value REAL NOT NULL CHECK(value>=0)
);
CREATE UNIQUE INDEX IF NOT EXISTS matrix_key ON commission_matrix(plan_year,plan_group,module,coalesce(row_from,-1e100),coalesce(column_from,-1e100));
CREATE TABLE IF NOT EXISTS monthly_targets (
  month TEXT NOT NULL, wn TEXT NOT NULL REFERENCES sales_master(id), name TEXT NOT NULL, sales_unit TEXT NOT NULL,
  sales_target REAL, collection_target REAL, cb_target INTEGER, mbc_target INTEGER, lines_target REAL, total_billing_days INTEGER,
  PRIMARY KEY(month,wn)
);
CREATE TABLE IF NOT EXISTS daily_figures (
  report_date TEXT NOT NULL, wn TEXT NOT NULL REFERENCES sales_master(id), name TEXT NOT NULL, sales_unit TEXT NOT NULL,
  billing_day INTEGER, turnover REAL, sales_target_mtd REAL, collected_amount REAL, collection_target_mtd REAL,
  mbc INTEGER, cb INTEGER, avg_lines REAL, cod_advance REAL, stf_pct REAL, collection_tf_pct REAL, fallback_sales REAL, fallback_collection REAL,
  PRIMARY KEY(report_date,wn)
);
CREATE INDEX IF NOT EXISTS targets_employee ON monthly_targets(wn,month);
CREATE INDEX IF NOT EXISTS daily_employee ON daily_figures(wn,report_date);
CREATE TABLE IF NOT EXISTS personal (user_id TEXT NOT NULL REFERENCES users(id), wn TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 1, payload TEXT NOT NULL, PRIMARY KEY(user_id,wn));
CREATE TABLE IF NOT EXISTS sessions (
  digest TEXT PRIMARY KEY, person TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL, seen_at INTEGER NOT NULL, history_id INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS session_person ON sessions(person,expires);
CREATE TABLE IF NOT EXISTS login_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT, person TEXT NOT NULL, name TEXT NOT NULL, username TEXT NOT NULL,
  wn TEXT, started INTEGER NOT NULL, expires INTEGER NOT NULL, ended INTEGER, reason TEXT, device TEXT NOT NULL, remembered INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS history_person ON login_history(person,id);
CREATE TABLE IF NOT EXISTS login_throttle (key TEXT PRIMARY KEY, failures INTEGER NOT NULL, until_at INTEGER NOT NULL);
INSERT OR IGNORE INTO shared(singleton,plan) VALUES (1,'{"year":2026,"sales":{"stf":[{"min":null},{"min":90,"incl":true},{"min":100,"incl":true},{"min":105,"incl":false},{"min":111,"incl":false},{"min":120,"incl":false}],"turnover":[{"min":null},{"min":100000,"incl":true},{"min":150000,"incl":true}],"grid":[[{"t":"fixed","v":0},{"t":"fixed","v":500},{"t":"fixed","v":1000}],[{"t":"fixed","v":500},{"t":"fixed","v":1000},{"t":"fixed","v":2000}],[{"t":"fixed","v":1000},{"t":"fixed","v":2000},{"t":"fixed","v":4000}],[{"t":"fixed","v":1500},{"t":"fixed","v":3000},{"t":"fixed","v":5000}],[{"t":"fixed","v":2000},{"t":"fixed","v":4000},{"t":"fixed","v":6000}],[{"t":"fixed","v":2500},{"t":"fixed","v":4500},{"t":"pct","v":5}]],"special":{"on":true,"minTurnover":150000,"minStf":120,"pct":5}},"collection":{"tiers":[{"min":null,"rate":0.25},{"min":75,"incl":true,"rate":0.5},{"min":85,"incl":true,"rate":0.75},{"min":95,"incl":true,"rate":1}],"codRate":1.25},"customer":{"gateMbc":20,"minSpend":300,"cb":[{"min":null},{"min":0,"incl":true},{"min":1,"incl":true},{"min":2,"incl":true},{"min":3,"incl":true},{"min":4,"incl":true}],"mbc":[{"min":20,"incl":true},{"min":31,"incl":true},{"min":41,"incl":true},{"min":51,"incl":true}],"grid":[[0,0,0,0],[0,0,100,200],[0,500,750,1000],[300,1000,1250,1500],[500,1250,1500,1750],[700,1500,1750,2000]]},"lines":{"gateStf":90,"tiers":[{"min":null,"v":0},{"min":7,"incl":true,"v":500},{"min":11,"incl":true,"v":1000},{"min":15,"incl":true,"v":2000},{"min":19,"incl":true,"v":3000}]}}');
INSERT OR IGNORE INTO commission_matrix(plan_year,plan_group,module,row_from,row_rule,column_from,column_rule,value_type,value) VALUES
(2026,'','Sales',null,null,null,null,'Fixed',0),
(2026,'','Sales',null,null,100000,'>=','Fixed',500),
(2026,'','Sales',null,null,150000,'>=','Fixed',1000),
(2026,'','Sales',90,'>=',null,null,'Fixed',500),
(2026,'','Sales',90,'>=',100000,'>=','Fixed',1000),
(2026,'','Sales',90,'>=',150000,'>=','Fixed',2000),
(2026,'','Sales',100,'>=',null,null,'Fixed',1000),
(2026,'','Sales',100,'>=',100000,'>=','Fixed',2000),
(2026,'','Sales',100,'>=',150000,'>=','Fixed',4000),
(2026,'','Sales',105,'>',null,null,'Fixed',1500),
(2026,'','Sales',105,'>',100000,'>=','Fixed',3000),
(2026,'','Sales',105,'>',150000,'>=','Fixed',5000),
(2026,'','Sales',111,'>',null,null,'Fixed',2000),
(2026,'','Sales',111,'>',100000,'>=','Fixed',4000),
(2026,'','Sales',111,'>',150000,'>=','Fixed',6000),
(2026,'','Sales',120,'>',null,null,'Fixed',2500),
(2026,'','Sales',120,'>',100000,'>=','Fixed',4500),
(2026,'','Sales',120,'>',150000,'>=','Percent',5),
(2026,'','Sales Special',120,'>=',150000,'>=','Percent',5),
(2026,'','Collection',null,null,null,null,'Percent',0.25),
(2026,'','Collection',75,'>=',null,null,'Percent',0.5),
(2026,'','Collection',85,'>=',null,null,'Percent',0.75),
(2026,'','Collection',95,'>=',null,null,'Percent',1),
(2026,'','Collection COD',null,null,null,null,'Percent',1.25),
(2026,'','Customer Gate',null,null,null,null,'Number',20),
(2026,'','Customer Min Spend',null,null,null,null,'Number',300),
(2026,'','Customer',null,null,20,'>=','Fixed',0),
(2026,'','Customer',null,null,31,'>=','Fixed',0),
(2026,'','Customer',null,null,41,'>=','Fixed',0),
(2026,'','Customer',null,null,51,'>=','Fixed',0),
(2026,'','Customer',0,'>=',20,'>=','Fixed',0),
(2026,'','Customer',0,'>=',31,'>=','Fixed',0),
(2026,'','Customer',0,'>=',41,'>=','Fixed',100),
(2026,'','Customer',0,'>=',51,'>=','Fixed',200),
(2026,'','Customer',1,'>=',20,'>=','Fixed',0),
(2026,'','Customer',1,'>=',31,'>=','Fixed',500),
(2026,'','Customer',1,'>=',41,'>=','Fixed',750),
(2026,'','Customer',1,'>=',51,'>=','Fixed',1000),
(2026,'','Customer',2,'>=',20,'>=','Fixed',300),
(2026,'','Customer',2,'>=',31,'>=','Fixed',1000),
(2026,'','Customer',2,'>=',41,'>=','Fixed',1250),
(2026,'','Customer',2,'>=',51,'>=','Fixed',1500),
(2026,'','Customer',3,'>=',20,'>=','Fixed',500),
(2026,'','Customer',3,'>=',31,'>=','Fixed',1250),
(2026,'','Customer',3,'>=',41,'>=','Fixed',1500),
(2026,'','Customer',3,'>=',51,'>=','Fixed',1750),
(2026,'','Customer',4,'>=',20,'>=','Fixed',700),
(2026,'','Customer',4,'>=',31,'>=','Fixed',1500),
(2026,'','Customer',4,'>=',41,'>=','Fixed',1750),
(2026,'','Customer',4,'>=',51,'>=','Fixed',2000),
(2026,'','Lines Gate',null,null,null,null,'Number',90),
(2026,'','Lines',null,null,null,null,'Fixed',0),
(2026,'','Lines',7,'>=',null,null,'Fixed',500),
(2026,'','Lines',11,'>=',null,null,'Fixed',1000),
(2026,'','Lines',15,'>=',null,null,'Fixed',2000),
(2026,'','Lines',19,'>=',null,null,'Fixed',3000);

-- 2027 starts with the same plan as 2026 (as in the previous implementation).
INSERT OR IGNORE INTO commission_matrix(plan_year,plan_group,module,row_from,row_rule,column_from,column_rule,value_type,value)
SELECT 2027,plan_group,module,row_from,row_rule,column_from,column_rule,value_type,value
FROM commission_matrix WHERE plan_year=2026 AND plan_group='';

COMMIT;
