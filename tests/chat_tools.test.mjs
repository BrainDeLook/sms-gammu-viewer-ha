import test from "node:test";
import assert from "node:assert/strict";
import { confirmationCode, matchesRule } from "../custom_components/sms_gammu_viewer/frontend/chat_tools.mjs";

test("explicit confirmation codes preserve zeros and handle either word order", () => {
  for (const [text, expected] of [
    ["Ваш код подтверждения: 001234", "001234"],
    ["0832 — код для входа в Яндекс", "0832"],
    ["Ваш пароль: 12345", "12345"],
    ["Your verification code is 002324.", "002324"],
    ["12345678 is your security code", "12345678"],
    ["Код для входа: 3456. Никому не сообщайте", "3456"],
  ]) assert.equal(confirmationCode(text), expected, text);
});

test("no standalone numbers, urls, amounts, long identifiers or dates", () => {
  for (const text of ["Начислили 1500 баллов на карту #0467", "Промокод 2312", "https://foo.ru/code=123456",
    "Код 1234567890", "Код: 1500 руб.", "Код 2026-03-16", "Код: +79990000000", "Код 1234.99"])
    assert.equal(confirmationCode(text), undefined, text);
});

test("folder rules match sender, address book or latest inbound SMS after reply", () => {
  const chat = {number:"Bank", contact_name:"Сбер", last_text:"Спасибо", last_incoming:"Выдан чек"};
  for (const rule of ["bank", "  сБеР ", "Оплата, ЧЕК"]) assert.ok(matchesRule(rule, chat));
  for (const rule of ["Спасибо", undefined, " , , ", ".*"]) assert.ok(!matchesRule(rule, chat));
});
