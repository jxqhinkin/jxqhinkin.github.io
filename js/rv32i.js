/* A deliberately small RV32I architectural interpreter for the observatory demo. */
(function (global) {
  'use strict';

  var registerAliases = {
    zero: 0, ra: 1, sp: 2, gp: 3, tp: 4,
    t0: 5, t1: 6, t2: 7, s0: 8, fp: 8, s1: 9,
    a0: 10, a1: 11, a2: 12, a3: 13, a4: 14, a5: 15, a6: 16, a7: 17,
    s2: 18, s3: 19, s4: 20, s5: 21, s6: 22, s7: 23, s8: 24, s9: 25, s10: 26, s11: 27,
    t3: 28, t4: 29, t5: 30, t6: 31
  };
  var supportedOps = {addi: true, add: true, sub: true, and: true, or: true, xor: true, lw: true, sw: true, beq: true, bne: true, jal: true, ebreak: true, ecall: true};

  function registerNumber(token) {
    var normalized = String(token || '').toLowerCase();
    if (Object.prototype.hasOwnProperty.call(registerAliases, normalized)) return registerAliases[normalized];
    var match = normalized.match(/^x(\d+)$/);
    return match ? Number(match[1]) : 0;
  }

  function numberValue(token) {
    var text = String(token || '').trim();
    if (/^-?0x/i.test(text)) {
      var sign = text.charAt(0) === '-' ? -1 : 1;
      return sign * parseInt(text.replace(/^-/, '').slice(2), 16);
    }
    return parseInt(text, 10) || 0;
  }

  function pcValue(text) {
    return numberValue(text) >>> 0;
  }

  function tokenize(instruction) {
    return String(instruction || '').replace(/[(),]/g, ' ').trim().split(/\s+/);
  }

  function formatPc(value) {
    return '0x' + (value >>> 0).toString(16).padStart(4, '0');
  }

  function normalizeInstruction(line, lineNumber) {
    var parts = tokenize(line);
    var op = String(parts.shift() || '').toLowerCase();
    if (!op) throw new Error('第 ' + lineNumber + ' 行没有指令');
    if (op === 'li') {
      if (parts.length !== 2) throw new Error('第 ' + lineNumber + ' 行：li 需要 rd, immediate');
      return 'addi ' + parts[0] + ', x0, ' + parts[1];
    }
    if (op === 'mv') {
      if (parts.length !== 2) throw new Error('第 ' + lineNumber + ' 行：mv 需要 rd, rs');
      return 'addi ' + parts[0] + ', ' + parts[1] + ', 0';
    }
    if (op === 'nop') return 'addi x0, x0, 0';
    if (op === 'j') {
      if (parts.length !== 1) throw new Error('第 ' + lineNumber + ' 行：j 需要 label');
      return 'jal x0, ' + parts[0];
    }
    return op + (parts.length ? ' ' + parts.join(', ') : '');
  }

  function parseAssembly(source) {
    var labels = Object.create(null);
    var instructions = [];
    var pc = 0;
    var lines = String(source || '').split(/\r?\n/);
    var ignoredDirective = /^(?:\.text|\.section|\.globl|\.global|\.align|\.type|\.size|\.option|\.attribute)\b/i;

    lines.forEach(function (rawLine, index) {
      var lineNumber = index + 1;
      var line = rawLine.replace(/(#|;|\/\/).*$/, '').trim();
      if (!line || ignoredDirective.test(line)) return;
      while (/^[A-Za-z_.$][\w.$]*\s*:/.test(line)) {
        var labelMatch = line.match(/^([A-Za-z_.$][\w.$]*)\s*:/);
        var label = labelMatch[1].toLowerCase();
        if (Object.prototype.hasOwnProperty.call(labels, label)) {
          throw new Error('第 ' + lineNumber + ' 行：标签重复 ' + labelMatch[1]);
        }
        labels[label] = pc;
        line = line.slice(labelMatch[0].length).trim();
        if (!line) return;
      }
      if (line.charAt(0) === '.') throw new Error('第 ' + lineNumber + ' 行：暂不支持伪指令 ' + line.split(/\s+/)[0]);
      var instruction = normalizeInstruction(line, lineNumber);
      var instructionOp = String(tokenize(instruction)[0] || '').toLowerCase();
      if (!supportedOps[instructionOp]) throw new Error('第 ' + lineNumber + ' 行：暂不支持指令 ' + instructionOp);
      instructions.push({pc: pc, instruction: instruction});
      pc += 4;
    });

    if (!instructions.length) throw new Error('没有找到可执行的汇编指令');

    return instructions.map(function (item) {
      var parts = tokenize(item.instruction);
      var op = String(parts[0] || '').toLowerCase();
      var targetIndex = op === 'beq' || op === 'bne' ? 3 : (op === 'jal' ? 2 : -1);
      if (targetIndex >= 0) {
        var target = String(parts[targetIndex] || '').toLowerCase();
        if (Object.prototype.hasOwnProperty.call(labels, target)) parts[targetIndex] = formatPc(labels[target]);
      }
      return {pc: formatPc(item.pc), instruction: parts[0] + (parts.length > 1 ? ' ' + parts.slice(1).join(', ') : '')};
    });
  }

  function run(program) {
    var registers = new Uint32Array(32);
    var memory = new Map();
    var byPc = new Map();
    var output = [];
    var pc = program.length ? pcValue(program[0].pc) : 0;
    var maxSteps = Math.max(program.length * 3, 32);

    program.forEach(function (item) { byPc.set(pcValue(item.pc), item); });

    for (var step = 0; step < maxSteps; step += 1) {
      var item = byPc.get(pc);
      if (!item) break;

      var parts = tokenize(item.instruction);
      var op = String(parts.shift() || '').toLowerCase();
      var nextPc = (pc + 4) >>> 0;
      var write = null;
      var memoryText = '';
      var aluText = '';
      var branchTaken = false;
      var halted = false;
      var rd;
      var rs1;
      var rs2;
      var immediate;
      var address;
      var value;

      if (op === 'addi') {
        rd = registerNumber(parts[0]);
        rs1 = registerNumber(parts[1]);
        immediate = numberValue(parts[2]);
        value = ((registers[rs1] | 0) + immediate) >>> 0;
        if (rd !== 0) { registers[rd] = value; write = {reg: 'x' + rd, value: value}; }
        aluText = (registers[rs1] | 0) + ' + ' + immediate + ' = ' + (value | 0);
      } else if (op === 'add' || op === 'sub' || op === 'and' || op === 'or' || op === 'xor') {
        rd = registerNumber(parts[0]);
        rs1 = registerNumber(parts[1]);
        rs2 = registerNumber(parts[2]);
        if (op === 'add') value = registers[rs1] + registers[rs2];
        if (op === 'sub') value = registers[rs1] - registers[rs2];
        if (op === 'and') value = registers[rs1] & registers[rs2];
        if (op === 'or') value = registers[rs1] | registers[rs2];
        if (op === 'xor') value = registers[rs1] ^ registers[rs2];
        value = value >>> 0;
        if (rd !== 0) { registers[rd] = value; write = {reg: 'x' + rd, value: value}; }
        aluText = (registers[rs1] | 0) + ' ' + op + ' ' + (registers[rs2] | 0) + ' = ' + (value | 0);
      } else if (op === 'lw') {
        rd = registerNumber(parts[0]);
        immediate = numberValue(parts[1]);
        rs1 = registerNumber(parts[2]);
        address = (registers[rs1] + immediate) >>> 0;
        value = memory.get(address) || 0;
        if (rd !== 0) { registers[rd] = value; write = {reg: 'x' + rd, value: value}; }
        memoryText = 'MEM[0x' + address.toString(16).padStart(4, '0') + '] → ' + value;
      } else if (op === 'sw') {
        rs2 = registerNumber(parts[0]);
        immediate = numberValue(parts[1]);
        rs1 = registerNumber(parts[2]);
        address = (registers[rs1] + immediate) >>> 0;
        value = registers[rs2] >>> 0;
        memory.set(address, value);
        memoryText = 'MEM[0x' + address.toString(16).padStart(4, '0') + '] ← ' + value;
      } else if (op === 'beq' || op === 'bne') {
        rs1 = registerNumber(parts[0]);
        rs2 = registerNumber(parts[1]);
        branchTaken = op === 'beq' ? registers[rs1] === registers[rs2] : registers[rs1] !== registers[rs2];
        if (branchTaken) nextPc = pcValue(parts[2]);
        aluText = 'compare ' + (registers[rs1] | 0) + ' / ' + (registers[rs2] | 0);
      } else if (op === 'jal') {
        rd = registerNumber(parts[0]);
        nextPc = pcValue(parts[1]);
        if (rd !== 0) { registers[rd] = (pc + 4) >>> 0; write = {reg: 'x' + rd, value: registers[rd]}; }
      } else if (op === 'ebreak' || op === 'ecall') {
        halted = true;
      }

      registers[0] = 0;
      output.push({
        pc: '0x' + pc.toString(16).padStart(4, '0'),
        instruction: item.instruction,
        op: String(item.op || op).toUpperCase(),
        write: write,
        memory: memoryText,
        alu: aluText,
        branchTaken: branchTaken,
        nextPc: '0x' + nextPc.toString(16).padStart(4, '0'),
        registers: Array.from(registers),
        note: item.note
      });

      pc = nextPc;
      if (halted) break;
    }
    return output;
  }

  global.HinkinRV32I = {run: run, parse: parseAssembly};
}(window));
