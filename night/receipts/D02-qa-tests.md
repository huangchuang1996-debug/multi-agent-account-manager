# PRISM1221-D02 QA 调用测试证据

- 分支：`prism1221/D02`
- 约束：未编译、未安装、未 checkout、未写共享 index、无实机动作
- 说明：测试证据不能冒充实机验收

## 调用路径

`prism_ops_report → status_json.production_report_clock/consume_historical_ops_reports → prism-ops-schedule.consumeOpsReportStatus`

## 命令

```
node --experimental-strip-types --test tests/prism-ops-report-d02.test.mjs tests/prism-ops-report-d02-caller.test.mjs
```

## 结果

10 通过 / 0 失败

## 复现

只读拉取 `prism1221/D02` 后，将本分支改动文件放入临时目录，执行上述命令。
