'use strict';

/**
 * Проверка структурной целостности state machine записей. Не касается БД —
 * только константа `ALLOWED_TRANSITIONS` из модели Appointment. Тест
 * гарантирует, что при рефакторинге не случайно не «разблокируют»
 * недопустимый переход и не сломают терминальный статус.
 *
 * Соответствует требованиям 7.4, 8.1, 9.3, 12.3 и разделу «State machine»
 * документа design.md.
 */

const { expect } = require('chai');
const Appointment = require('../../src/models/Appointment');

describe('Appointment state machine (smoke)', function () {
  it('ALLOWED_TRANSITIONS включает все 7 статусов', function () {
    const keys = Object.keys(Appointment.ALLOWED_TRANSITIONS);
    expect(keys).to.include.members([
      'Created', 'Confirmed', 'InService', 'Rescheduled',
      'Completed', 'Cancelled', 'Archived',
    ]);
  });

  it('Created → Confirmed/Cancelled/Rescheduled', function () {
    expect(Array.from(Appointment.ALLOWED_TRANSITIONS.Created))
      .to.deep.equal(['Confirmed', 'Cancelled', 'Rescheduled']);
  });

  it('Archived — терминальный (пустой массив)', function () {
    expect(Array.from(Appointment.ALLOWED_TRANSITIONS.Archived))
      .to.deep.equal([]);
  });

  it('InService → только Completed', function () {
    expect(Array.from(Appointment.ALLOWED_TRANSITIONS.InService))
      .to.deep.equal(['Completed']);
  });

  it('Completed → только Archived', function () {
    expect(Array.from(Appointment.ALLOWED_TRANSITIONS.Completed))
      .to.deep.equal(['Archived']);
  });

  it('Cancelled → только Archived', function () {
    expect(Array.from(Appointment.ALLOWED_TRANSITIONS.Cancelled))
      .to.deep.equal(['Archived']);
  });
});
