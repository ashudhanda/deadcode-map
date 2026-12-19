
package com.example
import androidx.room.Dao
import androidx.room.Database
import androidx.room.Entity
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.RoomDatabase
@Entity data class UserEntity(@PrimaryKey val id: Long, val name: String)
@Dao interface UserDao {
    @Query("SELECT * FROM UserEntity") fun all(): List<UserEntity>
    @Query("SELECT * FROM UserEntity WHERE id = :id") fun byId(id: Long): UserEntity
}
@Database(entities = [UserEntity::class], version = 1)
abstract class AppDb : RoomDatabase() {
    abstract fun userDao(): UserDao
}
class DbUser(private val dao: UserDao) {
    fun load(): String = dao.all().toString() + dao.byId(1).name
}
