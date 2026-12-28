import { Repository, FindOptionsWhere, ObjectLiteral } from 'typeorm';
import { NotFoundException } from '@nestjs/common';

/**
 * Base service class providing common CRUD operations
 * Extend this class to inherit standard database operations
 */
export abstract class BaseService<T extends ObjectLiteral> {
  constructor(protected readonly repository: Repository<T>) {}

  /**
   * Find all entities
   * @returns Promise<T[]>
   */
  async findAll(): Promise<T[]> {
    return this.repository.find();
  }

  /**
   * Find entity by ID
   * @param id - Entity ID
   * @returns Promise<T>
   * @throws NotFoundException if entity not found
   */
  async findById(id: string): Promise<T> {
    const entity = await this.repository.findOne({
      where: { id } as any
    });

    if (!entity) {
      throw new NotFoundException(`${this.entityName} with ID ${id} not found`);
    }

    return entity;
  }

  /**
   * Find entity by criteria
   * @param criteria - Search criteria
   * @returns Promise<T | null>
   */
  async findOne(criteria: FindOptionsWhere<T>): Promise<T | null> {
    return this.repository.findOne({ where: criteria });
  }

  /**
   * Find entities by criteria
   * @param criteria - Search criteria
   * @returns Promise<T[]>
   */
  async findBy(criteria: FindOptionsWhere<T>): Promise<T[]> {
    return this.repository.find({ where: criteria });
  }

  /**
   * Create new entity
   * @param data - Entity data
   * @returns Promise<T>
   */
  async create(data: Partial<T>): Promise<T> {
    const entity = this.repository.create(data as any);
    const saved = await this.repository.save(entity);
    return Array.isArray(saved) ? saved[0] : saved;
  }

  /**
   * Update entity by ID
   * @param id - Entity ID
   * @param data - Update data
   * @returns Promise<T>
   * @throws NotFoundException if entity not found
   */
  async update(id: string, data: Partial<T>): Promise<T> {
    await this.findById(id); // Ensure entity exists
    await this.repository.update(id, data as any);
    return this.findById(id);
  }

  /**
   * Delete entity by ID
   * @param id - Entity ID
   * @returns Promise<void>
   * @throws NotFoundException if entity not found
   */
  async remove(id: string): Promise<void> {
    const entity = await this.findById(id);
    await this.repository.remove(entity);
  }

  /**
   * Soft delete entity by ID
   * @param id - Entity ID
   * @returns Promise<void>
   * @throws NotFoundException if entity not found
   */
  async softRemove(id: string): Promise<void> {
    const entity = await this.findById(id);
    await this.repository.softRemove(entity);
  }

  /**
   * Count entities
   * @param criteria - Optional search criteria
   * @returns Promise<number>
   */
  async count(criteria?: FindOptionsWhere<T>): Promise<number> {
    return this.repository.count({ where: criteria });
  }

  /**
   * Check if entity exists
   * @param criteria - Search criteria
   * @returns Promise<boolean>
   */
  async exists(criteria: FindOptionsWhere<T>): Promise<boolean> {
    const count = await this.repository.count({ where: criteria });
    return count > 0;
  }

  /**
   * Entity name for error messages
   * Override in child classes
   */
  protected abstract get entityName(): string;
}
