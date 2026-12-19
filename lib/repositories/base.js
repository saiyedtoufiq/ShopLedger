'use strict';

class BaseRepository {
  constructor(model) {
    this.model = model;
  }

  find(id, transaction, lock = false) {
    return this.model.findByPk(id, { transaction, lock });
  }

  list(transaction, order = []) {
    return this.model.findAll({ transaction, order });
  }

  async insertMany(rows, transaction) {
    if (rows.length) await this.model.bulkCreate(rows, { transaction });
  }

  update(id, fields, transaction) {
    return this.model.update(fields, { where: { [this.model.primaryKeyAttribute]: id }, transaction });
  }

  remove(ids, transaction) {
    return this.model.destroy({ where: { [this.model.primaryKeyAttribute]: ids }, transaction });
  }
}

module.exports = BaseRepository;
