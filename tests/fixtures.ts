import type { AppSpec } from "../shared/app-spec";
import type { GenerationEvent } from "../shared/generation";

export const spec: AppSpec = {
  schemaVersion: 1, title: "任务清单", description: "记录任务",
  fields: [{ id: "name", label: "名称", type: "text", required: true }],
  view: { listFields: ["name"], searchFields: ["name"], filterFields: [] },
};

export function bytesStream(text: string, width = 7): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset === bytes.length) { controller.close(); return; }
      controller.enqueue(bytes.slice(offset, offset + width));
      offset += Math.min(width, bytes.length - offset);
    },
  });
}

export function eventStream(events: GenerationEvent[]): ReadableStream<Uint8Array> {
  return bytesStream(events.map((event) => `event: ${event.type}\r\ndata: ${JSON.stringify(event)}\r\n\r\n`).join(""));
}

export const brokenAccountingOutput = `{"summary:更新记账工具，支持消费金额币种选择", "appSpec":{"schemaVersion":1, "title:记账工具", "description:记录和管理消费信息", "fields:[{id:consume_name", "label:消费名称", "type:text", "required":true}, {"id:consume_date", "label:消费日期", "type:date", "required":true}, {"id:consume_amount", "label:消费金额", "type:number", "required":true}, {"id:consume_currency", "label:币种", "type:select", "required":true, "options:[CNY", "USD", "EUR"]}, {"id:consumer", "label:消费人员", "type:select", "required":true, "options:[自己", "家人", "朋友", "同事"]}], "view:{listFields:[consume_name", "consume_date", "consume_amount", "consume_currency"], "searchFields:[consume_name"], "filterFields:[consumer", "consume_currency"]}}}`;

export const accountingSpec: AppSpec = {
  schemaVersion: 1, title: "记账工具", description: "记录和管理消费信息",
  fields: [
    { id: "consume_name", label: "消费名称", type: "text", required: true },
    { id: "consume_date", label: "消费日期", type: "date", required: true },
    { id: "consume_amount", label: "消费金额", type: "number", required: true },
    { id: "consume_currency", label: "币种", type: "select", required: true, options: ["CNY", "USD", "EUR"] },
    { id: "consumer", label: "消费人员", type: "select", required: true, options: ["自己", "家人", "朋友", "同事"] },
  ],
  view: {
    listFields: ["consume_name", "consume_date", "consume_amount", "consume_currency"],
    searchFields: ["consume_name"], filterFields: ["consumer", "consume_currency"],
  },
};
