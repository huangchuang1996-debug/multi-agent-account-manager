# PRISM1221-E01 QA 调用测试证据

- 分支：`prism1221/E01`
- 约束：未编译、未安装、未 checkout、未写共享 index、无实机动作
- 说明：测试证据不能冒充实机验收

## 调用路径

`prism-devices.inspect(claim) → prism_devices.local_with_holder → claim_device_lease；mobileCollectSequenceWithLease → reclaimMobileDevice`

## 命令

```
node --experimental-strip-types --test tests/prism-mobile-collect-e01.test.mjs tests/prism-mobile-collect-e01-caller.test.mjs
```

## 结果

9 通过 / 0 失败

## 复现

只读拉取 `prism1221/E01` 后，将本分支改动文件放入临时目录，执行上述命令。
